import type { Client, DashboardData, InvoiceDoc } from "@/content/clients/types";
import { approvesInPortal } from "@/config/plans";
import { needsExploitEvidence, requiredGaps } from "@/lib/portal/draft-gaps";

/**
 * "Needs your attention": the top of the client dashboard.
 *
 * Pure, with `now` passed in, so the rules are testable and the server render
 * never disagrees with itself. Every item links to a flow that already exists
 * (the agreement accept form, Stripe's hosted invoice, the upload page, a
 * draft's document). A report draft has no flow of its own to complete, so it
 * carries a "Mark as done" button, and a question carries an answer box (see
 * markItemDone and answerQuestion in app/portal/[client]/actions.ts).
 */

export type ActionItem = {
  id: string;
  kind: "agreement" | "invoice" | "upload" | "report" | "question" | "reply";
  title: string;
  detail: string;
  href: string;
  /** Opens off-site (Stripe, the upload page). */
  external: boolean;
  /** ISO timestamp or YYYY-MM-DD the item is due by. */
  due?: string;
  urgency: "overdue" | "soon" | "normal";
  /** The client can clear this themselves with "Mark as done". */
  completable: boolean;
  /** For a question: every finding waiting on its answer. */
  cves?: string[];
  /** For a question: what we asked, word for word. */
  question?: string;
};

/** Short stable hash, so a question keeps its id when the list around it changes. */
function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** A stage's title on the report page. An incident's second report has its own name on ENISA's platform. */
export function stageTitle(stage: string, kind?: string): string {
  if (kind === "incident" && stage === "notification") return "Incident notification";
  return REPORT_STAGE_TITLES[stage] ?? stage;
}

/** "the 24-hour early warning for CVE-2026-1 in Gateway 1.9", or the case's own name instead of a CVE. */
export function reportName(r: ReportRef & { title?: string }): string {
  return `the ${stageLabel(r.stage)} for ${r.title ? `“${r.title}”` : r.cve}${r.product ? ` in ${r.product}` : ""}`;
}

/** What identifies a draft. One CVE can hit several products, and each needs its own report. */
export type ReportRef = { cve: string; stage: string; product?: string };

/** "LC-40 room controller 2.6" as "lc-40-room-controller-2.6", for ids and links. */
export function productKey(product: string): string {
  return product.toLowerCase().replace(/[^a-z0-9.]+/g, "-");
}

/** Also the topic of the draft's message thread (see messages.ts). */
export function reportItemId(r: ReportRef): string {
  return `report:${r.cve}:${r.stage}${r.product ? `:${productKey(r.product)}` : ""}`;
}

/**
 * One question can hold up many findings, and the client is asked it once. So
 * the CVE is not part of the id: a finding that closes, or a new one waiting on
 * the same answer, never brings an answered question back.
 */
export function questionItemId(q: { product: string; component: string; question: string }): string {
  return `question:${shortHash(`${q.product} ${q.component} ${q.question}`)}`;
}

const STAGE_LABELS: Record<string, string> = {
  early_warning: "24-hour early warning",
  notification: "72-hour notification",
  final: "final report",
  advisory: "customer advisory",
};

export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage.replace(/_/g, " ");
}

/** The three Article 14 stages, in order, as the report page names them. */
export const REPORT_STAGES = ["early_warning", "notification", "final"] as const;

export const REPORT_STAGE_TITLES: Record<string, string> = {
  early_warning: "Early warning",
  notification: "Vulnerability notification",
  final: "Final report",
};

/**
 * Where a report draft opens: its own page when the pipeline sent the
 * paste-ready fields, otherwise the finding (older drafts, advisories).
 */
export function reportHref(slug: string, r: ReportRef & { fields?: unknown[] }): string {
  const product = r.product ? `?product=${encodeURIComponent(productKey(r.product))}` : "";
  return r.fields && r.fields.length > 0
    ? `/portal/${slug}/reports/${encodeURIComponent(r.cve)}/${encodeURIComponent(r.stage)}${product}`
    : `/portal/${slug}/findings#${r.cve}`;
}

const DAY = 86_400_000;

function dueTime(due: string): number {
  // A bare date is due at the end of that day, Irish business time being
  // close enough to UTC that a client is never told "overdue" on the day.
  return /^\d{4}-\d{2}-\d{2}$/.test(due)
    ? new Date(`${due}T23:59:59Z`).getTime()
    : new Date(due).getTime();
}

function urgencyFor(due: string | undefined, now: Date, soonWithinMs: number): ActionItem["urgency"] {
  if (!due) return "normal";
  const left = dueTime(due) - now.getTime();
  if (left < 0) return "overdue";
  return left <= soonWithinMs ? "soon" : "normal";
}

export function deriveActionItems(
  client: Client,
  dashboard: DashboardData | null,
  now: Date,
  /** Slugs of agreement documents already signed (looked up from Airtable). */
  signedDocs: ReadonlySet<string> = new Set(),
  /** Slugs of invoice documents already paid in full (flag in the file, or Stripe). */
  settledInvoices: ReadonlySet<string> = new Set(),
  /** How many uploads this client has already sent. Once any have arrived we stop asking. */
  uploadsReceived = 0,
  /** Ids of the drafts whose present version the client has approved (lib/portal/approval.ts). */
  approvedReports: ReadonlySet<string> = new Set()
): ActionItem[] {
  const base = `/portal/${client.slug}`;
  const items: ActionItem[] = [];
  // Same default as docStatus() in content/clients/index.ts, inlined so this
  // module stays free of the registry and testable on its own.
  const live = client.docs.filter((d) => (d.status ?? "live") === "live");

  for (const doc of live) {
    const p = doc.payload;
    if (p.type === "agreement" && !p.acceptedOn && !signedDocs.has(doc.slug)) {
      items.push({
        id: `agreement:${doc.slug}`,
        kind: "agreement",
        title: "Sign the client agreement",
        detail: "Read it through, then type your name to accept. Onboarding starts once it is signed.",
        href: `${base}/${doc.slug}`,
        external: false,
        urgency: "normal",
        completable: false,
      });
    }
    if (p.type === "invoice" && !p.paid && !settledInvoices.has(doc.slug)) {
      const inv = p as InvoiceDoc;
      items.push({
        id: `invoice:${doc.slug}`,
        kind: "invoice",
        title: `Pay invoice ${inv.number}`,
        detail:
          client.onlinePayment === false
            ? "Pay by bank transfer using the details on the invoice."
            : "Pay online by card or bank transfer, or use the details on the invoice.",
        href: inv.payUrl ?? `${base}/${doc.slug}`,
        external: Boolean(inv.payUrl),
        due: inv.due,
        urgency: urgencyFor(inv.due, now, 3 * DAY),
        completable: false,
      });
    }
  }

  // Firmware: the portal's own Upload page by default, an external link only
  // when the client file sets one. `firmwareUpload: false` stops asking.
  if (uploadsReceived === 0 && (client.uploadUrl || client.firmwareUpload !== false)) {
    items.push({
      id: "upload",
      kind: "upload",
      title: "Send us your firmware and build files",
      detail: "Upload them here. Files are encrypted in your browser and stay in the EU.",
      href: client.uploadUrl ?? `${base}/upload`,
      external: Boolean(client.uploadUrl),
      urgency: "normal",
      completable: false,
    });
  }

  if (dashboard) {
    for (const r of dashboard.reports) {
      // Drafts carry no "submitted" flag, so one whose deadline has passed may
      // well be done. Only open deadlines are asked for; past ones stay in
      // the activity feed.
      if (!r.dueAt || dueTime(r.dueAt) < now.getTime()) continue;
      const id = reportItemId(r);
      const name = reportName(r);
      // On Assured the approval is given, by name, on the draft's own page.
      // "Mark as done" would record a submission instead, so it is not offered.
      const approveThere = approvesInPortal(client) && Boolean(r.fields?.length) && REPORT_STAGES.some((s) => s === r.stage);
      const approved = approveThere && approvedReports.has(id);
      const unsure = needsExploitEvidence(r);
      const gaps = requiredGaps(r.fields);
      items.push({
        id,
        kind: "report",
        title: `${approved ? "You approved" : unsure ? "Check if you need to send" : "Approve"} ${name}`,
        detail: approved
          ? "If we submit for you, there is nothing more to do. If you submit it yourself, record that on the draft's page."
          : unsure
            ? "It is on an exploited list, which alone does not make a report mandatory. Tell us if it has been exploited in your product."
          : gaps > 0
            ? `The draft needs ${gaps === 1 ? "one fact" : `${gaps} facts`} only you have. They are marked on its page.`
          : approveThere
            ? "The draft is ready. Read it and approve it on its page. If we submit for you, we submit only the version you approve."
            : r.fields && r.fields.length > 0
            ? "The draft is ready. Check it, copy each field into ENISA's Single Reporting Platform and submit it there."
            : "We have sent you the draft. Approve it and submit it on ENISA's Single Reporting Platform.",
        href: reportHref(client.slug, r),
        external: false,
        due: r.dueAt,
        urgency: urgencyFor(r.dueAt, now, 6 * 3_600_000),
        completable: !approveThere,
      });
    }

    const asked = new Map<string, ActionItem>();
    for (const q of dashboard.questions ?? []) {
      const id = questionItemId(q);
      const same = asked.get(id);
      if (same) {
        if (!same.cves!.includes(q.cve)) same.cves!.push(q.cve);
        continue;
      }
      const item: ActionItem = {
        id,
        kind: "question",
        title: `A question about ${q.component} in ${q.product}`,
        detail: q.question,
        href: `${base}/findings#${q.cve}`,
        external: false,
        urgency: "normal",
        completable: false,
        cves: [q.cve],
        question: q.question,
      };
      asked.set(id, item);
      items.push(item);
    }
    for (const item of asked.values()) {
      if (item.cves!.length > 1) item.detail = `${item.question} ${item.cves!.length} findings wait on this answer.`;
    }
  }

  const rank = { overdue: 0, soon: 1, normal: 2 } as const;
  return items.sort((a, b) => {
    if (rank[a.urgency] !== rank[b.urgency]) return rank[a.urgency] - rank[b.urgency];
    const ad = a.due ? dueTime(a.due) : Infinity;
    const bd = b.due ? dueTime(b.due) : Infinity;
    return ad - bd;
  });
}
