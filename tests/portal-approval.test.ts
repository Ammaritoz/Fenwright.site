import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Written approval of a report draft (Assured): who approved exactly which
 * version. Airtable's SDK is mocked, so these run the real action and the real
 * lib/airtable.ts, and assert the row that would be stored.
 */
const { cookieJar, select, all, create, snapshot, limit } = vi.hoisted(() => ({
  cookieJar: new Map<string, string>(),
  select: vi.fn(),
  all: vi.fn(),
  create: vi.fn(),
  snapshot: { current: null as unknown },
  limit: vi.fn(async (..._a: unknown[]) => ({ success: true })),
}));

vi.mock("airtable", () => ({
  default: class FakeAirtable {
    base() {
      return (table: string) => ({ select: (o: unknown) => select(table, o), create: (r: unknown) => create(table, r) });
    }
  },
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: (n: string) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n)! } : undefined), set: vi.fn() }),
  headers: () => new Headers({ "user-agent": "vitest", "x-real-ip": "203.0.113.9" }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/portal/dashboard", () => ({ getDashboard: async () => snapshot.current }));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: limit }));

import { approveReport } from "@/app/portal/[client]/actions";
import { approvesInPortal } from "@/config/plans";
import { getClient } from "@/content/clients";
import type { DashboardData } from "@/content/clients/types";
import { listReportApprovals } from "@/lib/airtable";
import { deriveActionItems, reportItemId } from "@/lib/portal/action-items";
import { approvalState, approvedReportIds, canApprove, draftHash } from "@/lib/portal/approval";
import { sessionCookieName, signSession } from "@/lib/portal/cookie";
import { dashboardFixture } from "@/lib/portal/dashboard-fixture";

const SLUG = "lowmoor-controls-222d0f7e";
const client = getClient(SLUG)!;

/** The fixture's draft with its one required gap filled in, so it can be approved. */
function filled(): DashboardData {
  const d = dashboardFixture();
  for (const f of d.reports[0].fields!) if (f.value.includes("CLIENT TO CONFIRM")) f.value = "Ireland, Germany";
  return d;
}
let data: DashboardData;
let ITEM: string;
let HASH: string;

const send = (over: Record<string, string | null> = {}) => {
  const f = new FormData();
  const values = { slug: SLUG, itemId: ITEM, hash: HASH, name: "Declan Farrell", role: "Head of Engineering", approved: "yes", ...over };
  for (const [k, v] of Object.entries(values)) if (v !== null) f.set(k, v);
  return approveReport({}, f);
};
const row = (item: string, hash: string, at: string, who = "Aoife Byrne (CTO)") => ({
  fields: { Document: `Approval ${item} sha256:${hash}`, SignatoryName: who, AcceptedAt: at },
});

beforeEach(async () => {
  vi.stubEnv("PORTAL_COOKIE_SECRET", "0".repeat(64));
  vi.stubEnv("AIRTABLE_RECORDS_API_KEY", "test-key-do-not-use-in-production");
  vi.stubEnv("AIRTABLE_RECORDS_BASE_ID", "appTestRecords");
  client.subscription = { plan: "founding-assured", startsOn: "2027-01-04" };
  data = filled();
  snapshot.current = { ok: true, data };
  ITEM = reportItemId(data.reports[0]);
  HASH = draftHash(data.reports[0]);
  select.mockReset().mockReturnValue({ all });
  all.mockReset().mockResolvedValue([]);
  create.mockReset().mockResolvedValue([]);
  limit.mockReset().mockResolvedValue({ success: true });
  cookieJar.clear();
  cookieJar.set(sessionCookieName(SLUG), await signSession(SLUG));
});

describe("draftHash", () => {
  it("is a SHA-256 that is stable for the same draft and changes with any submitted content", () => {
    const r = data.reports[0];
    expect(HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(draftHash(structuredClone(r))).toBe(HASH);
    const changed = [
      { ...r, cve: "CVE-2026-1" },
      { ...r, stage: "final" },
      { ...r, product: "Other 1.0" },
      { ...r, fields: r.fields!.slice(1) },
      { ...r, fields: [...r.fields!].reverse() },
      { ...r, fields: r.fields!.map((f, i) => (i === 3 ? { ...f, value: `${f.value} ` } : f)) },
    ];
    expect(new Set([HASH, ...changed.map(draftHash)]).size).toBe(changed.length + 1);
  });

  it("does not change when the pipeline only syncs the same draft again", () => {
    const synced = { ...data.reports[0], createdAt: null };
    expect(draftHash(synced)).toBe(HASH);
  });
});

describe("approveReport", () => {
  it("records who, role, client, product, CVE, stage, UTC time and the version", async () => {
    expect(await send()).toEqual({ ok: true });
    expect(create).toHaveBeenCalledOnce();
    const [table, [{ fields }]] = create.mock.calls[0];
    expect(table).toBe("Agreements");
    expect(fields).toMatchObject({
      ClientSlug: SLUG,
      BusinessName: client.business.name,
      SignatoryName: "Declan Farrell (Head of Engineering)",
      Document: `Approval report:CVE-2026-31337:early_warning:lc-gw-building-gateway-1.9 sha256:${HASH}`,
      Ip: "203.0.113.9",
    });
    expect(fields.AcceptedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  });

  it("refuses without a session, or with another client's", async () => {
    cookieJar.clear();
    expect((await send()).error).toMatch(/session/i);
    cookieJar.set(sessionCookieName(SLUG), await signSession("another-client-00000000"));
    expect((await send()).error).toMatch(/session/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses when the draft has changed since the page was read", async () => {
    data.reports[0].fields![3].value += " Updated.";
    expect((await send()).error).toMatch(/this draft changed.*read it again/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("needs a name, a role and the tick", async () => {
    expect((await send({ name: " " })).error).toMatch(/name/i);
    expect((await send({ role: "" })).error).toMatch(/role/i);
    expect((await send({ approved: null })).error).toMatch(/tick/i);
    expect((await send({ hash: "nope" })).error).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a draft this client does not have", async () => {
    expect((await send({ itemId: ITEM.replace("31337", "00001") })).error).toMatch(/no longer available/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a draft that still has a required gap", async () => {
    data = dashboardFixture();
    snapshot.current = { ok: true, data };
    expect((await send({ hash: draftHash(data.reports[0]) })).error).toMatch(/missing/i);
    expect(create).not.toHaveBeenCalled();
  });

  it("is only for clients on Assured", async () => {
    client.subscription = { plan: "founding-core", startsOn: "2027-01-04" };
    expect((await send()).error).toBeTruthy();
    client.subscription = undefined;
    expect((await send()).error).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it("says so when saving fails or storage is not set up", async () => {
    create.mockRejectedValueOnce(new Error("airtable down"));
    const failed = await send();
    expect(failed.ok).toBeUndefined();
    expect(failed.error).toMatch(/not recorded/i);
    vi.stubEnv("AIRTABLE_RECORDS_BASE_ID", "");
    expect((await send()).error).toMatch(/not recorded/i);
  });

  it("does not store a second approval of the same version, but does store one for a new version", async () => {
    all.mockResolvedValue([row(ITEM, HASH, "2026-12-20T10:00:00.000Z")]);
    expect((await send()).error).toMatch(/already approved/i);
    expect(create).not.toHaveBeenCalled();
    all.mockResolvedValue([row(ITEM, "a".repeat(64), "2026-12-20T10:00:00.000Z")]);
    expect((await send()).ok).toBe(true);
  });

  it("stops at the rate limit", async () => {
    limit.mockResolvedValueOnce({ success: false });
    expect((await send()).error).toMatch(/too many/i);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("reading approvals", () => {
  it("asks only for this client's approvals and ignores signed agreements", async () => {
    all.mockResolvedValue([
      row(ITEM, HASH, "2026-12-20T10:00:00.000Z"),
      { fields: { Document: "agreement", SignatoryName: "X", AcceptedAt: "2026-12-01T10:00:00.000Z" } },
    ]);
    const list = await listReportApprovals(SLUG);
    expect(select.mock.calls[0][1].filterByFormula).toContain(`{ClientSlug}='${SLUG}'`);
    expect(list).toEqual([{ itemId: ITEM, hash: HASH, by: "Aoife Byrne (CTO)", at: "2026-12-20T10:00:00.000Z" }]);
  });

  it("gives null, not an empty list, when it cannot look", async () => {
    all.mockRejectedValue(new Error("down"));
    expect(await listReportApprovals(SLUG)).toBeNull();
  });

  it("tells current, changed-since, none and unknown apart, going by the newest approval", () => {
    const r = data.reports[0];
    const a = { itemId: ITEM, hash: HASH, by: "A (CTO)", at: "2026-12-20T10:00:00.000Z" };
    const old = { ...a, hash: "b".repeat(64), at: "2026-12-19T10:00:00.000Z" };
    expect(approvalState([old, a], r)).toEqual({ status: "current", approval: a });
    expect(approvalState([old], r)).toEqual({ status: "changed", approval: old });
    expect(approvalState([a, { ...old, at: "2026-12-21T10:00:00.000Z" }], r).status).toBe("changed");
    expect(approvalState([{ ...a, itemId: "report:CVE-2026-31337:early_warning" }], r)).toEqual({ status: "none" });
    expect(approvalState(null, r)).toEqual({ status: "unknown" });
    expect(approvedReportIds([a], data.reports)).toEqual(new Set([ITEM]));
    expect(approvedReportIds([old], data.reports).size).toBe(0);
  });
});

describe("where approval applies", () => {
  it("is Assured only, and only for the three Article 14 stages with a readable draft", () => {
    const r = data.reports[0];
    expect(approvesInPortal(client)).toBe(true);
    expect(canApprove(client, r)).toBe(true);
    expect(canApprove(client, { ...r, stage: "advisory" })).toBe(false);
    expect(canApprove(client, { ...r, fields: [] })).toBe(false);
    expect(approvesInPortal({ subscription: { plan: "founding-core" } })).toBe(false);
    expect(approvesInPortal({})).toBe(false);
  });

  it("on the dashboard, Assured approves on the draft's page rather than with Mark as done", () => {
    const item = (approved?: Set<string>) =>
      deriveActionItems(client, data, new Date(), new Set(), new Set(), 1, approved).find((i) => i.id === ITEM)!;
    expect(item()).toMatchObject({ completable: false, title: expect.stringMatching(/^Approve the/) });
    expect(item(new Set([ITEM])).title).toMatch(/^You approved the/);
    client.subscription = { plan: "founding-core", startsOn: "2027-01-04" };
    expect(item().completable).toBe(true);
  });
});
