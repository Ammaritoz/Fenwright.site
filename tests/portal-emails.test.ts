import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every email the portal sends: it goes once, a failure is never reported as sent, and it is tried again. */

type Row = Record<string, any>;
const { db } = vi.hoisted(() => ({ db: { Outbox: [] as any[], Messages: [] as any[], down: false, hang: false, n: 0 } }));

/** Enough of Airtable to keep rows. Filters by the Key the code asks for, or by nothing (the "since" filter is checked separately). */
vi.mock("airtable", () => ({
  default: class {
    base() {
      return (table: "Outbox" | "Messages") => {
        const act = async <T,>(f: () => T): Promise<T> => {
          if (db.hang) await new Promise(() => {});
          if (db.down) throw new Error("Airtable down");
          return f();
        };
        return {
          select: ({ filterByFormula }: { filterByFormula: string }) => {
            const key = /^\{Key\}='(.*)'$/.exec(filterByFormula)?.[1];
            const since = /^IS_AFTER\(CREATED_TIME\(\),'(.*)'\)$/.exec(filterByFormula)?.[1];
            if (!key && !since) throw new Error(`unexpected filter ${filterByFormula}`);
            const find = () => act(() => db[table].filter((r: Row) => (key ? r.fields.Key === key : r._rawJson.createdTime > since!)));
            return { firstPage: find, all: find };
          },
          create: ([{ fields }]: Row[]) =>
            act(() => {
              const row = { id: `rec${++db.n}`, fields, _rawJson: { createdTime: new Date().toISOString() } };
              db[table].push(row);
              return [row];
            }),
          update: ([{ id, fields }]: Row[]) => act(() => Object.assign(db[table].find((r: Row) => r.id === id).fields, fields)),
        };
      };
    }
  },
}));

import { sendPortalEmail, sweepEmails } from "@/lib/portal/outbox";
import { isExampleAddress, sendEmail } from "@/lib/email";
import { POST as sweepRoute } from "@/app/api/email/sweep/route";
import { GET as cron } from "@/app/api/cron/billing-notices/route";

const SLUG = "lowmoor-controls-222d0f7e";
const mail = { to: "aoife@lowmoor.ie", subject: "S", body: "Hello\n", clientSlug: SLUG, key: "k1" };
const fetchMock = vi.fn();
const ok = () => new Response(JSON.stringify({ id: "e1" }), { status: 200 });
const refuse = (status: number, name = "x_error") => new Response(JSON.stringify({ name, message: "bad address aoife@lowmoor.ie" }), { status });
const sent = () => fetchMock.mock.calls.map(([, init]) => ({ ...JSON.parse(init.body), key: init.headers["Idempotency-Key"] }));
const message = (over: Row = {}, createdTime = new Date().toISOString()) => {
  const id = `msg${++db.n}`;
  db.Messages.push({ id, _rawJson: { createdTime }, fields: { ClientSlug: SLUG, Topic: "CVE-2026-1", Author: "Fenwright", Body: "secret answer", ...over } });
  return id;
};

beforeEach(() => {
  Object.assign(db, { Outbox: [], Messages: [], down: false, hang: false });
  vi.useRealTimers();
  vi.stubEnv("AIRTABLE_RECORDS_API_KEY", "k");
  vi.stubEnv("AIRTABLE_RECORDS_BASE_ID", "appTest");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("EMAIL_FROM", "Fenwright <contact@mail.fenwright.ie>");
  vi.stubEnv("ALERT_EMAIL_TOKEN", "t".repeat(64));
  vi.stubEnv("CRON_SECRET", "c".repeat(32));
  fetchMock.mockReset().mockImplementation(async () => ok());
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("sending one email", () => {
  it("records it, sends it from our domain with a copy to us, and marks when it went", async () => {
    await expect(sendPortalEmail(mail)).resolves.toBe(true);
    expect(sent()).toEqual([
      { from: "Fenwright <contact@mail.fenwright.ie>", to: [mail.to], subject: "S", text: "Hello", bcc: ["contact@fenwright.ie"], reply_to: "contact@fenwright.ie", key: "k1" },
    ]);
    expect(db.Outbox[0].fields).toMatchObject({ To: mail.to, Key: "k1", LastError: "" });
    expect(db.Outbox[0].fields.SentAt).toMatch(/^\d{4}-/);
  });
  it("goes once", async () => {
    await sendPortalEmail(mail);
    await expect(sendPortalEmail(mail)).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.Outbox).toHaveLength(1);
  });
  it("throws when it did not go, keeps why, and a later try uses the same row", async () => {
    fetchMock.mockImplementationOnce(async () => refuse(422, "validation_error"));
    await expect(sendPortalEmail(mail)).rejects.toThrow("Resend send failed (422 validation_error)");
    expect(db.Outbox[0].fields.SentAt).toBeUndefined();
    expect(db.Outbox[0].fields.LastError).toBe("Resend send failed (422 validation_error)");
    await expect(sendPortalEmail(mail)).resolves.toBe(true);
    expect(db.Outbox).toHaveLength(1);
    expect(db.Outbox[0].fields).toMatchObject({ LastError: "", SentAt: expect.any(String) });
  });
  it("is recorded as unsent when the email service is not set up", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    await expect(sendPortalEmail(mail)).rejects.toThrow("not set");
    expect(db.Outbox[0].fields.LastError).toContain("not set");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("still goes when Airtable is down", async () => {
    db.down = true;
    await expect(sendPortalEmail(mail)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("still goes when Airtable hangs", async () => {
    vi.useFakeTimers();
    db.hang = true;
    const going = sendPortalEmail(mail);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(going).resolves.toBe(true);
  });
  it("never sends to a made-up address, and does not keep trying", async () => {
    await sendPortalEmail({ ...mail, to: "declan@example.com" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.Outbox[0].fields).toMatchObject({ SentAt: expect.any(String), LastError: expect.stringContaining("Not sent") });
    expect(isExampleAddress("a@mail.example.org") && isExampleAddress("a@x.test")).toBe(true);
    expect(isExampleAddress("a@myexample.com") || isExampleAddress("a@example.ie")).toBe(false);
  });
});

describe("Resend's answers", () => {
  const go = () => sendEmail({ to: mail.to, subject: "S", text: "T", key: "k" });
  it("counts a key it already took as gone, but not one still in progress", async () => {
    fetchMock.mockImplementationOnce(async () => refuse(409, "invalid_idempotent_request"));
    await expect(go()).resolves.toBeUndefined();
    fetchMock.mockImplementationOnce(async () => refuse(409, "concurrent_idempotent_requests"));
    await expect(go()).rejects.toThrow("409");
  });
  it("never repeats the address in an error, even from a page that is not JSON", async () => {
    fetchMock.mockImplementationOnce(async () => refuse(422));
    await expect(go()).rejects.not.toThrow("aoife");
    fetchMock.mockImplementationOnce(async () => new Response("<html>aoife", { status: 502 }));
    await expect(go()).rejects.toThrow(/^Resend send failed \(502\)$/);
  });
});

describe("the sweep", () => {
  it("sends what failed, once, with the text as first written", async () => {
    fetchMock.mockImplementationOnce(async () => refuse(500));
    await sendPortalEmail({ ...mail, body: "- first line" }).catch(() => {});
    await expect(sweepEmails()).resolves.toEqual({ sent: 1, failed: 0, reasons: [] });
    expect(sent()[1]).toEqual(sent()[0]);
    expect(sent()[1].text).toBe("- first line");
    await expect(sweepEmails()).resolves.toEqual({ sent: 0, failed: 0, reasons: [] });
  });
  it("tells us when a client wrote, once, without what they wrote", async () => {
    const id = message({ Author: "Client", Recheck: "Does not affect us" });
    await sweepEmails();
    await sweepEmails();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ to: ["contact@fenwright.ie"], subject: "Portal message: Lowmoor Controls on CVE-2026-1", key: `message:${id}` });
    expect(sent()[0].bcc).toBeUndefined();
    expect(sent()[0].text).toContain(`https://airtable.com/appTest/tbl3D1necduHDhOuA/${id}`);
    expect(sent()[0].text).toContain("recheck: Does not affect us");
    expect(sent()[0].text).not.toContain("secret");
  });
  it("leaves alone a row still being typed, an unknown client, and anything older than 3 days", async () => {
    message({ Body: " " });
    message({ Author: undefined });
    message({ ClientSlug: "nobody" });
    message({ Author: "Client" }, new Date(Date.now() - 4 * 86_400_000).toISOString());
    db.Outbox.push({ id: "old", _rawJson: { createdTime: new Date(Date.now() - 3.5 * 86_400_000).toISOString() }, fields: { Subject: "S", To: mail.to, Body: "B", Key: "old" } });
    await expect(sweepEmails()).resolves.toEqual({ sent: 0, failed: 0, reasons: [] });
  });
  it("stops at the daily limit and counts the rest as failed", async () => {
    for (let i = 0; i < 4; i++) message({ Author: "Client" });
    fetchMock.mockImplementationOnce(async () => ok()).mockImplementation(async () => refuse(429, "daily_quota_exceeded"));
    await expect(sweepEmails()).resolves.toEqual({ sent: 1, failed: 3, reasons: ["Resend send failed (429 daily_quota_exceeded)"] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("one bad address does not stop the others", async () => {
    for (let i = 0; i < 3; i++) message({ Author: "Client" });
    fetchMock.mockImplementationOnce(async () => refuse(422));
    await expect(sweepEmails()).resolves.toMatchObject({ sent: 2, failed: 1 });
  });
});

describe("our reply", () => {
  it("emails the client a link and nothing we wrote", async () => {
    const { messageEmail } = await import("@/lib/portal/outbox");
    const m = messageEmail({ id: "r1", clientSlug: SLUG, topic: "attack:202612222144-abc123", author: "Fenwright", recheck: null })!;
    expect(m).toMatchObject({ to: "declan@example.com", subject: "We replied in your Fenwright portal", key: "message:r1" });
    expect(m.body).toContain("Hello Declan,");
    expect(m.body).toContain("about the attack you reported.");
    expect(m.body).toContain(`/portal/${SLUG}`);
  });
});

describe("who can start a sweep", () => {
  const post = (auth?: string) => sweepRoute(new NextRequest("https://x.test/api/email/sweep", { method: "POST", headers: auth ? { authorization: auth } : {} }));
  it("only the pipeline", async () => {
    expect((await post()).status).toBe(401);
    expect((await post("Bearer wrong")).status).toBe(401);
    const res = await post(`Bearer ${"t".repeat(64)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 0, failed: 0, reasons: [] });
  });
  it("an unreadable outbox is an error, never 'nothing to send'", async () => {
    db.down = true;
    expect((await post(`Bearer ${"t".repeat(64)}`)).status).toBe(502);
    vi.stubEnv("AIRTABLE_RECORDS_BASE_ID", "");
    expect((await post(`Bearer ${"t".repeat(64)}`)).status).toBe(502);
  });
  it("the daily cron sweeps too, and survives a failure", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    message({ Author: "Client" });
    const run = () => cron(new NextRequest("https://x.test/c", { headers: { authorization: `Bearer ${"c".repeat(32)}` } }));
    expect((await (await run()).json()).emails).toEqual({ sent: 1, failed: 0, reasons: [] });
    db.down = true;
    expect((await run()).status).toBe(200);
  });
});
