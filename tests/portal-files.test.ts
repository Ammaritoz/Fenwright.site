import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Downloads and the alert email endpoint: who can reach them, and what they do when something is down. */

const { transaction, queueClientEmail } = vi.hoisted(() => ({
  transaction: vi.fn(async (..._a: any[]) => [[], []] as any[]),
  queueClientEmail: vi.fn(async (..._a: any[]) => true),
}));
vi.mock("@neondatabase/serverless", () => ({
  neon: () => Object.assign((s: TemplateStringsArray, ...v: unknown[]) => ({ text: s.join("?"), v }), { transaction }),
}));
vi.mock("@/lib/airtable", () => ({ queueClientEmail }));

import { GET } from "@/app/portal/[client]/files/[name]/route";
import { POST } from "@/app/api/alerts/email/route";
import { listFiles } from "@/lib/portal/files";
import { sessionCookieName, signSession } from "@/lib/portal/cookie";
import { middleware } from "@/middleware";

const SLUG = "lowmoor-controls-222d0f7e";
const url = (name: string, slug = SLUG) => `https://x.test/portal/${slug}/files/${encodeURIComponent(name)}`;
async function get(name: string, session: string | null = SLUG, slug = SLUG) {
  const headers = session ? { cookie: `${sessionCookieName(slug)}=${await signSession(session)}` } : undefined;
  return GET(new NextRequest(url(name, slug), { headers }), { params: { client: slug, name } });
}

beforeEach(() => {
  vi.stubEnv("PORTAL_COOKIE_SECRET", "0".repeat(64));
  vi.stubEnv("PORTAL_DB_READ_URL", "postgresql://reader@example.invalid/db");
  vi.stubEnv("PORTAL_DASHBOARD_FIXTURE", "");
  vi.stubEnv("ALERT_EMAIL_TOKEN", "t".repeat(64));
  vi.spyOn(console, "error").mockImplementation(() => {});
  transaction.mockReset();
  queueClientEmail.mockReset();
  queueClientEmail.mockResolvedValue(true);
});

describe("downloading a file", () => {
  const row = { content_type: "text/csv; charset=utf-8", body: Buffer.from("a,é\n").toString("base64") };

  it("sends this client's file as a download, reading only as this client", async () => {
    transaction.mockResolvedValue([[], [row]]);
    const res = await get("decision-log.csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="decision-log.csv"');
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("a,é\n");
    const [queries, options] = transaction.mock.calls[0];
    expect(queries[0].v).toEqual([SLUG]);
    expect(queries[1].v).toEqual([SLUG, "decision-log.csv"]);
    expect(options).toEqual({ readOnly: true });
  });

  it("is refused with no session, or another client's, before any read", async () => {
    expect((await get("decision-log.csv", null)).status).toBe(401);
    expect((await get("decision-log.csv", "another-client-00000000")).status).toBe(401);
    expect((await middleware(new NextRequest(url("decision-log.csv")))).headers.get("location")).toContain("/unlock");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("knows no other client and no odd names", async () => {
    expect((await get("x.csv", "nobody", "nobody")).status).toBe(404);
    for (const name of ["../secrets", 'a".html', "a\r\nSet-Cookie: x", ".env"]) expect((await get(name)).status).toBe(404);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("never serves a type that could open as a page", async () => {
    transaction.mockResolvedValue([[], [{ ...row, content_type: "text/html" }]]);
    expect((await get("x.html")).headers.get("content-type")).toBe("application/octet-stream");
  });

  it("tells a missing file from an outage", async () => {
    transaction.mockResolvedValue([[], []]);
    expect((await get("gone.csv")).status).toBe(404);
    transaction.mockRejectedValue(new Error("neon down"));
    expect((await get("decision-log.csv")).status).toBe(503);
  });
});

describe("listing files", () => {
  it("is empty before the table exists, and null in an outage", async () => {
    transaction.mockRejectedValueOnce(Object.assign(new Error("no table"), { code: "42P01" }));
    expect(await listFiles(SLUG)).toEqual([]);
    transaction.mockRejectedValueOnce(new Error("down"));
    expect(await listFiles(SLUG)).toBeNull();
  });
  it("shows what is there", async () => {
    transaction.mockResolvedValue([[], [{ name: "a.csv", title: "A", kind: "log", bytes: 12, updated_at: new Date("2026-12-01T10:00:00Z") }, { name: "../x", title: "", kind: "log", bytes: 1, updated_at: new Date() }]]);
    expect(await listFiles(SLUG)).toEqual([{ name: "a.csv", title: "A", kind: "log", bytes: 12, updatedAt: "2026-12-01T10:00:00.000Z" }]);
  });
});

describe("POST /api/alerts/email", () => {
  const good = { slug: SLUG, to: "aoife@lowmoor.example", subject: "Alert: CVE-2026-1", body: "Hello", key: `alert:${SLUG}:1-2:2026-12-22T10:00:00+00:00` };
  const post = (body: unknown, token: string | null = "t".repeat(64)) =>
    POST(new NextRequest("https://x.test/api/alerts/email", { method: "POST", body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }));

  it("queues one email for a known client", async () => {
    expect((await post(good)).status).toBe(200);
    expect(queueClientEmail).toHaveBeenCalledWith({ to: good.to, subject: good.subject, body: "Hello", clientSlug: SLUG, key: good.key });
  });
  it("refuses a wrong, missing or unset token", async () => {
    expect((await post(good, "wrong")).status).toBe(401);
    expect((await post(good, null)).status).toBe(401);
    vi.stubEnv("ALERT_EMAIL_TOKEN", "");
    expect((await post(good, "")).status).toBe(401);
    expect(queueClientEmail).not.toHaveBeenCalled();
  });
  it.each([[{ to: "nope" }, 400], [{ subject: "a\nBcc: x@y.z" }, 400], [{ key: "alert:other:1" }, 400], [{ body: "" }, 400], [{ slug: "nobody", key: "alert:nobody:1" }, 404]])(
    "refuses %o",
    async (over, status) => {
      expect((await post({ ...good, ...over })).status).toBe(status);
      expect(queueClientEmail).not.toHaveBeenCalled();
    },
  );
  it("reports a failure so the pipeline tries again, without the address", async () => {
    queueClientEmail.mockRejectedValue(new Error("x"));
    const res = await post(good);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("aoife");
  });
});
