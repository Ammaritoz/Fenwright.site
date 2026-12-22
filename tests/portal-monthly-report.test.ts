import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { getClient } from "@/content/clients";
import type { ReportDoc } from "@/content/clients/types";

// The .tsx files rely on Next's automatic JSX runtime; vitest's default needs React in scope.
vi.stubGlobal("React", await import("react"));
const { Report } = await import("@/components/portal/docs/Report");

const client = getClient("lowmoor-controls-222d0f7e")!;
const payload: ReportDoc = {
  type: "report",
  period: "2027-02",
  summary: "Quiet month.",
  metrics: { componentsMonitored: 1, vulnerabilitiesMatched: 0, assessedNotAffected: 0, assessedAffected: 0, reportableEvents: 0, medianHoursToAssessment: null },
  actionsTaken: [],
  nextMonth: [],
};
const html = (p: ReportDoc) => renderToStaticMarkup(createElement(Report, { client, payload: p }));

describe("monthly report, how products are locked down", () => {
  it("is left out when the payload has none", () => {
    expect(html(payload)).not.toContain("How it is locked down");
    expect(html({ ...payload, lockedDown: { title: "How it is locked down", note: "N", products: [] } })).not.toContain("How it is locked down");
  });

  it("shows each product's checks, what was seen and what changed", () => {
    const out = html({
      ...payload,
      lockedDown: {
        title: "How it is locked down",
        note: "Nobody ran the device.",
        products: [
          { product: "LC-40 2.6", items: [{ title: "Passwords", label: "Gap", detail: "One shared password.", seen: "/etc/shadow", change: "New this month" }] },
          { product: "LC-GW 1.9", items: [{ title: "Updates", label: "OK", detail: "Signed." }] },
        ],
      },
    });
    for (const t of ["How it is locked down", "Nobody ran the device.", "LC-40 2.6", "Gap", "One shared password.", "Seen: /etc/shadow", "New this month", "LC-GW 1.9", "OK"]) {
      expect(out).toContain(t);
    }
    expect(out.match(/Seen:/g)).toHaveLength(1);
  });
});
