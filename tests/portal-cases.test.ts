import { describe, expect, it } from "vitest";
import { getClient } from "@/content/clients";
import { deriveActionItems, reportHref, reportItemId, reportName, stageTitle } from "@/lib/portal/action-items";
import { dashboardFixture } from "@/lib/portal/dashboard-fixture";
import { parseDashboard } from "@/lib/portal/dashboard-schema";
import { needsExploitEvidence } from "@/lib/portal/draft-gaps";

/** Drafts for attacks and incidents the client told us about, which have no CVE and no finding. */

const client = getClient("lowmoor-controls-222d0f7e")!;
const now = new Date();
const incident = {
  cve: "INC-20261222-3F9A",
  kind: "incident" as const,
  title: "Update signing key stolen",
  product: "LC-GW building gateway 1.9",
  stage: "early_warning",
  createdAt: now.toISOString(),
  dueAt: new Date(now.getTime() + 20 * 3_600_000).toISOString(),
  fields: [{ label: "Summary", requirement: "required" as const, value: "[CLIENT TO CONFIRM: what happened]" }],
};

describe("cases in the portal", () => {
  it("reach the page through the schema, and an unknown kind is refused", () => {
    const d = { ...dashboardFixture(now), reports: [incident] };
    const r = parseDashboard(JSON.parse(JSON.stringify(d)));
    expect(r.ok && r.data.reports[0]).toMatchObject({ kind: "incident", title: incident.title });
    expect(parseDashboard({ ...d, reports: [{ ...incident, kind: "rumour" }] }).ok).toBe(false);
  });

  it("are called by their name and never blamed on a list", () => {
    const items = deriveActionItems(client, { ...dashboardFixture(now), reports: [incident] }, now);
    const item = items.find((i) => i.id === reportItemId(incident))!;
    expect(item.title).toBe("Approve the 24-hour early warning for “Update signing key stolen” in LC-GW building gateway 1.9");
    expect(item.detail).toContain("one fact");
    expect(item.detail).not.toMatch(/exploited list/);
    expect(item.href).toBe(reportHref(client.slug, incident));
    expect(needsExploitEvidence(incident)).toBe(false);
    expect(needsExploitEvidence({ fields: incident.fields })).toBe(true); // the same text on a listed CVE still asks
  });

  it("use ENISA's name for an incident's second report", () => {
    expect(stageTitle("notification", "incident")).toBe("Incident notification");
    expect(stageTitle("notification", "attack")).toBe("Vulnerability notification");
    expect(stageTitle("early_warning", "incident")).toBe("Early warning");
    expect(reportName({ cve: "CVE-2026-1", stage: "final" })).toBe("the final report for CVE-2026-1");
  });
});
