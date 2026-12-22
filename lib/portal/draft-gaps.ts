import type { ReportField } from "@/content/clients/types";

/**
 * What an Article 14 draft still needs from the client. Pure, so the dashboard
 * panel, the action list and the draft's own page all say the same thing.
 */

/** A fact only the client has. A draft missing a required one is not finished. */
export const GAP = /\[CLIENT TO CONFIRM: ([^\]]+)\]/;

export function requiredGaps(fields: readonly ReportField[] = []): number {
  return fields.filter((f) => f.requirement === "required" && GAP.test(f.value)).length;
}

/** What decides how a draft is talked about: its fields, and whether it is a case the client told us about. */
type Draft = { fields?: readonly ReportField[]; kind?: string };

/** ENISA's fields where fenwright-watch says what is known about exploitation (article14.py fields()). */
const EXPLOITATION_FIELDS = new Set(["Summary", "General nature of the exploit"]);

/**
 * True while nobody has said whether this product itself was exploited. Being on
 * an exploited list does not make a report mandatory on its own, so until then
 * the portal asks, rather than telling the client a report is due.
 *
 * Never for a case: the client told us about the attack or incident, and a
 * person here confirmed the facts, before anything was drafted.
 */
export function needsExploitEvidence({ fields = [], kind }: Draft): boolean {
  return !kind && fields.some((f) => EXPLOITATION_FIELDS.has(f.label) && GAP.test(f.value));
}
