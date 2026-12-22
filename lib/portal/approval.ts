import { createHash } from "node:crypto";
import { approvesInPortal } from "@/config/plans";
import type { Client, DashboardData, ReportField } from "@/content/clients/types";
import type { ReportApproval } from "@/lib/airtable";
import { REPORT_STAGES, reportItemId } from "@/lib/portal/action-items";

/**
 * Written approval of one exact version of an Article 14 draft.
 *
 * The version is a SHA-256 of the draft, always computed on the server from the
 * stored snapshot. Server only (node:crypto), but pure, so the rules are tested
 * directly. Storage is in lib/airtable.ts.
 */

type Draft = DashboardData["reports"][number];

/** A fact only the client has. A draft missing a required one is not finished. */
export const GAP = /\[CLIENT TO CONFIRM: ([^\]]+)\]/;

export function requiredGaps(fields: readonly ReportField[] = []): number {
  return fields.filter((f) => f.requirement === "required" && GAP.test(f.value)).length;
}

/**
 * Covers what identifies the report and every field that goes to ENISA, in
 * order. Leaves out sync times and our own notes on the draft, so an approval
 * only lapses when the report itself changes. Changing this recipe makes every
 * existing approval read as one for an earlier version.
 */
export function draftHash(r: Pick<Draft, "cve" | "product" | "stage" | "fields">): string {
  const content = [r.cve, r.product ?? "", r.stage, (r.fields ?? []).map((f) => [f.label, f.requirement, f.value])];
  return createHash("sha256").update(JSON.stringify(content), "utf8").digest("hex");
}

/** Approval is for clients we may submit for, on a draft that goes to ENISA and that they can read here. */
export function canApprove(client: Pick<Client, "subscription">, r: Pick<Draft, "stage" | "fields">): boolean {
  return approvesInPortal(client) && REPORT_STAGES.some((s) => s === r.stage) && Boolean(r.fields?.length);
}

export type ApprovalState =
  | { status: "current" | "changed"; approval: ReportApproval }
  | { status: "none" }
  /** The records could not be read, which is not the same as no approval. */
  | { status: "unknown" };

/** Where a draft stands, going by its newest approval. */
export function approvalState(approvals: readonly ReportApproval[] | null, r: Draft): ApprovalState {
  if (!approvals) return { status: "unknown" };
  const id = reportItemId(r);
  const [newest] = approvals.filter((a) => a.itemId === id).sort((a, b) => b.at.localeCompare(a.at));
  if (!newest) return { status: "none" };
  return { status: newest.hash === draftHash(r) ? "current" : "changed", approval: newest };
}

/** Ids of the drafts whose present version is approved. */
export function approvedReportIds(approvals: readonly ReportApproval[] | null, reports: readonly Draft[]): Set<string> {
  return new Set(reports.filter((r) => approvalState(approvals, r).status === "current").map(reportItemId));
}
