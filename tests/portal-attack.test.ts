import { beforeEach, describe, expect, it, vi } from "vitest";

/** "I think we've been attacked": nobody may believe help is coming when it is not. */

const { cookieJar, logMessage, sendPortalEmail, listMessages, sendSms, sms, limit } = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
  logMessage: vi.fn(async (..._a: any[]) => "rec1"),
  sendPortalEmail: vi.fn(async (..._a: any[]) => true),
  listMessages: vi.fn(async (..._a: any[]) => [] as any[]),
  sendSms: vi.fn(async (..._a: any[]) => {}),
  sms: { on: true },
  limit: { ok: true, broken: false },
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (n: string) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n)! } : undefined), set: vi.fn() }),
  headers: () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/airtable", () => ({ logMessage, listMessages }));
vi.mock("@/lib/portal/outbox", () => ({ sendPortalEmail, messageEmail: (m: any) => ({ to: "contact@fenwright.ie", key: `message:${m.id}` }) }));
vi.mock("@/lib/sms", () => ({ sendSms, smsConfigured: () => sms.on }));
vi.mock("@/lib/portal/dashboard", () => ({ getDashboard: async () => ({ ok: false, reason: "unreachable" }) }));
vi.mock("@/lib/portal/checkout", () => ({}));
vi.mock("@/lib/portal/subscription", () => ({}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: vi.fn(async () => {
    if (limit.broken) throw new Error("redis down");
    return { success: limit.ok };
  }),
}));

import { postMessage, reportAttack } from "@/app/portal/[client]/actions";
import { attackSchema, attackSms, attackTopic, isAttackTopic, emergencyPhone, noticedTime, onCallPhones, reachUs } from "@/lib/portal/attack-report";
import { threadHref, topicLabel } from "@/lib/portal/messages";
import { sessionCookieName, signSession } from "@/lib/portal/cookie";

const SLUG = "lowmoor-controls-222d0f7e";
const form = (over: Record<string, string> = {}) => {
  const f = new FormData();
  const all = { slug: SLUG, kind: "attack", product: "LC-GW building gateway 1.9", what: "Someone logged in from outside.", phone: "+353 86 123 4567", name: "Aoife", ...over };
  for (const [k, v] of Object.entries(all)) f.set(k, v);
  return f;
};

beforeEach(async () => {
  vi.stubEnv("PORTAL_COOKIE_SECRET", "0".repeat(64));
  vi.stubEnv("ONCALL_CLIENT_PHONE", "+353 1 555 0100");
  vi.stubEnv("ONCALL_PHONES", "+353860000001, +353 86 000 0002");
  vi.spyOn(console, "error").mockImplementation(() => {});
  cookieJar.clear();
  cookieJar.set(sessionCookieName(SLUG), await signSession(SLUG));
  for (const m of [logMessage, sendPortalEmail, listMessages, sendSms]) m.mockReset();
  logMessage.mockResolvedValue("rec1");
  sendPortalEmail.mockResolvedValue(true);
  listMessages.mockResolvedValue([]);
  sendSms.mockResolvedValue(undefined);
  Object.assign(sms, { on: true });
  Object.assign(limit, { ok: true, broken: false });
});

describe("reportAttack", () => {
  it("saves it, texts everyone on call and sends a dated copy", async () => {
    const r = await reportAttack({}, form({ noticedLocal: "2026-12-01T10:00", noticedAt: "2026-12-01T10:00:00.000Z", cve: "CVE-2026-1" }));
    expect(r).toMatchObject({ ok: true, saved: true, texted: true, phone: "+353 86 123 4567" });
    expect(sendSms.mock.calls.map((c) => c[0])).toEqual(["+353860000001", "+353860000002"]);
    expect(sendSms.mock.calls[0][1]).toContain("+353 86 123 4567");
    const m = logMessage.mock.calls[0][0];
    expect(m.clientSlug).toBe(SLUG);
    expect(isAttackTopic(m.topic)).toBe(true);
    for (const part of ["Someone logged in", "2026-12-01 10:00 UTC", "CVE-2026-1", "Aoife", "LC-GW"]) expect(m.body).toContain(part);
    expect(sendPortalEmail.mock.calls[0][0].body).toContain("will phone you");
  });

  it("works without the dashboard, a time, a product or a name", async () => {
    const r = await reportAttack({}, form({ product: "", name: "", kind: "nonsense" }));
    expect(r.ok).toBe(true);
    expect(logMessage.mock.calls[0][0].body).toContain("First noticed: not given");
    expect(logMessage.mock.calls[0][0].body).toContain("Not sure yet");
  });

  it("says so when the text fails, and does not promise a call", async () => {
    sendSms.mockRejectedValue(new Error("Telnyx down"));
    const r = await reportAttack({}, form());
    expect(r).toMatchObject({ ok: true, saved: true, texted: false });
    const mail = sendPortalEmail.mock.calls[0][0].body;
    expect(mail).toContain("please phone us on +353 1 555 0100");
    expect(mail).not.toContain("will phone you");
  });

  it("one of two texts getting through is enough", async () => {
    sendSms.mockRejectedValueOnce(new Error("bad number"));
    expect(await reportAttack({}, form())).toMatchObject({ ok: true, texted: true });
  });

  it("still texts when it cannot be saved, and sends no receipt", async () => {
    logMessage.mockRejectedValue(new Error("Airtable down"));
    expect(await reportAttack({}, form())).toMatchObject({ ok: true, saved: false, texted: true });
    expect(sendPortalEmail).not.toHaveBeenCalled();
  });

  it("does not keep them waiting when the save hangs", async () => {
    vi.useFakeTimers();
    logMessage.mockReturnValue(new Promise(() => {}));
    const pending = reportAttack({}, form());
    await vi.waitFor(() => expect(logMessage).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(9000);
    vi.useRealTimers();
    expect(await pending).toMatchObject({ ok: true, saved: false, texted: true });
  });

  it("is an error telling them to phone when nothing got through", async () => {
    logMessage.mockRejectedValue(new Error("x"));
    sms.on = false;
    const r = await reportAttack({}, form());
    expect(r.ok).toBeUndefined();
    expect(r.error).toMatch(/did not reach us.*phone/i);
  });

  it("is not called texted when no number is set up", async () => {
    vi.stubEnv("ONCALL_PHONES", "");
    vi.stubEnv("INTAKE_NOTIFY_PHONE", "");
    expect(await reportAttack({}, form())).toMatchObject({ ok: true, texted: false });
  });

  it("a failed receipt or a broken rate limiter does not undo the report", async () => {
    sendPortalEmail.mockRejectedValue(new Error("x"));
    limit.broken = true;
    expect(await reportAttack({}, form())).toMatchObject({ ok: true, texted: true });
  });

  it("past the limit it says it was not sent", async () => {
    limit.ok = false;
    expect((await reportAttack({}, form())).error).toMatch(/not sent.*phone/i);
    expect(sendSms).not.toHaveBeenCalled();
  });

  it.each([
    [{ what: " " }, /what happened/i],
    [{ phone: "call me" }, /phone number/i],
    [{ noticedLocal: "2099-01-01T00:00", noticedAt: "2099-01-01T00:00:00.000Z" }, /future/i],
  ])("refuses %o and sends nothing", async (over, says) => {
    expect((await reportAttack({}, form(over as unknown as Record<string, string>))).error).toMatch(says);
    expect(sendSms).not.toHaveBeenCalled();
    expect(logMessage).not.toHaveBeenCalled();
  });

  it("needs this client's session", async () => {
    cookieJar.clear();
    cookieJar.set(sessionCookieName(SLUG), await signSession("another-client-00000000"));
    const { error } = await reportAttack({}, form());
    expect(error).toMatch(/session.*phone/i);
    expect(error).not.toContain("+353 1 555 0100"); // the on-call number is for signed-in clients
    expect(sendSms).not.toHaveBeenCalled();
  });
});

describe("the attack thread", () => {
  it("takes a follow-up only on a report this client made", async () => {
    const f = new FormData();
    const topic = attackTopic(new Date(), "abc123");
    for (const [k, v] of Object.entries({ slug: SLUG, topic, body: "More" })) f.set(k, v);
    expect((await postMessage({}, f)).error).toMatch(/no longer available/);
    listMessages.mockRejectedValueOnce(new Error("Airtable down"));
    expect((await postMessage({}, f)).error).toMatch(/try again/);
    listMessages.mockResolvedValue([{ topic }]);
    expect((await postMessage({}, f)).ok).toBe(true);
    expect(threadHref(SLUG, topic)).toBe(`/portal/${SLUG}/report-attack#${topic}`);
    expect(topicLabel(topic)).toBe("The attack you reported");
  });
});

describe("the rules", () => {
  const input = (over = {}) => attackSchema.parse({ slug: SLUG, what: "It broke.", phone: "0861234567", ...over });
  it("keeps the text short whatever was typed, and on one line", () => {
    const i = input({ name: "N".repeat(120), phone: "+353 86 123 4567", product: "P".repeat(300) });
    const text = attackSms("B".repeat(200), i, "x".repeat(200));
    expect(text.length).toBeLessThanOrEqual(400);
    expect(attackSms("B", input({ name: "a\nPhone 1 now" }), "x")).not.toContain("\n");
  });
  it("never cuts the phone number off, however long the name", () => {
    expect(attackSms("B", input({ name: "N".repeat(120), phone: "+353 86 123 4567" }), "x")).toContain("+353 86 123 4567");
  });
  it("keeps a local time it cannot place as local", () => {
    expect(noticedTime({ noticedLocal: "2026-12-22T14:30", noticedAt: "" }, new Date()).text).toContain("their local time");
    expect(noticedTime({ noticedLocal: "x", noticedAt: "rubbish" }, new Date()).text).toContain("their local time");
  });
  it("reads the on-call list", () => {
    expect(onCallPhones({ ONCALL_PHONES: "+353860000001,+353860000001, 086 1" })).toEqual(["+353860000001"]);
    expect(onCallPhones({ ONCALL_PHONES: "", INTAKE_NOTIFY_PHONE: "+353860000009" })).toEqual(["+353860000009"]);
    expect(onCallPhones({})).toEqual([]);
  });
  it("gives a number only when there is one", () => {
    expect(emergencyPhone({ ONCALL_CLIENT_PHONE: " +353 1 555 0100 " })).toBe("+353 1 555 0100");
    for (const v of ["", "soon", "0861234567", undefined]) expect(emergencyPhone({ ONCALL_CLIENT_PHONE: v })).toBeNull();
    expect(reachUs(null)).toMatch(/your contact at Fenwright, or email .+@/);
  });
});
