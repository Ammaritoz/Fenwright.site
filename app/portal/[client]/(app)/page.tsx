import { notFound } from "next/navigation";
import { getClient, visibleDocs } from "@/content/clients";
import type { Client, DashboardData, InvoiceDoc } from "@/content/clients/types";
import { documents } from "@/config/documents";
import { getDashboard } from "@/lib/portal/dashboard";
import { getAgreementAcceptance, listCompletions, listReportApprovals, listUploads } from "@/lib/airtable";
import { getMessages } from "@/lib/portal/message-data";
import { freshReplies, threadHref, threadsByTopic, topicLabel } from "@/lib/portal/messages";
import { clientCanPayOnline, invoiceBalance, isSettled, stripePaidAmount } from "@/lib/portal/checkout";
import { deriveActionItems, questionItemId, reportHref, reportItemId, type ActionItem } from "@/lib/portal/action-items";
import { approvedReportIds } from "@/lib/portal/approval";
import { needsExploitEvidence, requiredGaps } from "@/lib/portal/draft-gaps";
import { formatMoney } from "@/lib/portal/format";
import { getBilling, type Billing } from "@/lib/portal/subscription";
import { BILLING_INTERVALS, DEFAULT_INTERVAL, PLANS, approvesInPortal, periodPrice, type BillingInterval } from "@/config/plans";
import {
  ActivityFeed,
  BillingCard,
  DataUnavailable,
  DeadlinePanel,
  EngagementProgress,
  Figures,
  NeedsYou,
  OpenMatchesChart,
  Outcomes,
  PlanCard,
  type PlanBilling,
  SupportCard,
  type BillingSummary,
  type Deadline,
} from "@/components/portal/dashboard/Widgets";
import { MonthPicker } from "@/components/portal/dashboard/MonthPicker";
import { monthLabel, monthOptions, monthView, pickMonth } from "@/lib/portal/periods";

/**
 * The client's landing page: what needs them, how monitoring is going, where
 * onboarding is, and what they owe. Documents live one click away.
 *
 * Live figures come from Neon via getDashboard(); everything else comes from
 * the client's own file. If Neon cannot be read, the client-file parts still
 * render, so a database blip never locks a client out of signing or paying.
 */
export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: { client: string };
  searchParams: { month?: string };
}) {
  const client = getClient(params.client);
  if (!client) notFound();

  const now = new Date();
  const docs = visibleDocs(client).live;
  // Each of these fails soft, so one slow service never costs the whole page.
  const [result, done, messages, uploads, billing, approvals, signed, paid] = await Promise.all([
    getDashboard(client.slug),
    listCompletions(client.slug),
    getMessages(client.slug),
    listUploads(client.slug),
    getBilling(client, now),
    approvesInPortal(client) ? listReportApprovals(client.slug) : null,
    Promise.all(docs.map((d) => d.payload.type === "agreement" && getAgreementAcceptance(client.slug, d.slug))),
    // What Stripe has already collected for each live invoice, looked up once and
    // shared by the attention list and the billing card, so both agree with it.
    Promise.all(docs.map((d) => (d.payload.type === "invoice" ? stripePaidAmount(client, d.payload) : 0))),
  ]);

  // What the client has already marked done is hidden everywhere it would show.
  const data = result.ok
    ? {
        ...result.data,
        reports: result.data.reports.filter((r) => !done.has(reportItemId(r))),
        questions: (result.data.questions ?? []).filter((q) => !done.has(questionItemId(q))),
      }
    : null;
  const signedDocs = new Set(docs.filter((_, i) => signed[i]).map((d) => d.slug));
  const invoices = docs.flatMap((d, i) => (d.payload.type === "invoice" ? [{ slug: d.slug, inv: d.payload, paidOnline: paid[i] }] : []));
  const settledInvoices = new Set(invoices.filter((i) => isSettled(i.inv, i.paidOnline)).map((i) => i.slug));

  const items = [
    // Our replies first: the client asked something and is waiting to hear.
    ...freshReplies(threadsByTopic(messages), now).map(
      (t): ActionItem => ({
        id: `reply:${t.topic}`,
        kind: "reply",
        title: t.outcome && t.outcome === t.last ? `Recheck done: ${t.outcome.outcome?.toLowerCase()}` : "We replied",
        detail: topicLabel(t.topic),
        href: threadHref(client.slug, t.topic),
        external: false,
        urgency: "normal",
        completable: false,
      })
    ),
    ...deriveActionItems(client, data, now, signedDocs, settledInvoices, uploads.length, approvedReportIds(approvals, data?.reports ?? [])),
  ];
  const plan = planBilling(client, billing, now);

  // The soonest open reporting deadline gets the clock; everything else that
  // needs the client is listed beside it.
  const deadline = data ? nextDeadline(data, items, now, client.slug) : null;
  const rest = items.filter((i) => i.id !== deadline?.itemId);
  // The month picker: ?month=YYYY-MM, only months the pipeline offers (monitored, at most 12).
  const options = data ? monthOptions(data, now) : [now.toISOString().slice(0, 7)];
  const selected = pickMonth(options, searchParams.month);
  const view = data ? monthView(data, selected, now) : null;
  const hasChart = Boolean(view && view.points.length > 1);
  const live = Boolean(data?.monitoring);

  return (
    <div className="mx-auto max-w-[76rem]">
      <header className="mb-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <MonthPicker slug={client.slug} options={options.map((p) => [p, monthLabel(p)])} selected={selected} />
        {!deadline && rest.length === 0 && <p className="text-[0.84rem] text-night-dim">Nothing is waiting on you.</p>}
      </header>

      <div className="space-y-4">
        {(deadline || rest.length > 0) && (
          <div className="grid gap-4 lg:grid-cols-3">
            {deadline && <DeadlinePanel deadline={deadline} now={now} slug={client.slug} />}
            {rest.length > 0 && <NeedsYou items={rest} now={now} slug={client.slug} wide={!deadline} />}
          </div>
        )}

        {data && view ? <Figures data={data} view={view} /> : <DataUnavailable reason={result.ok ? "invalid" : result.reason} />}

        {data && hasChart && (
          <div className="grid gap-4 lg:grid-cols-3">
            <OpenMatchesChart data={data} view={view!} now={now} />
            <Outcomes data={data} />
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-3">
          {data && <ActivityFeed data={data} now={now} />}
          <div className={`flex flex-col gap-4 ${data ? "" : "lg:col-start-3"}`}>
            {data && !hasChart && <Outcomes data={data} />}
            {!live && (
              <EngagementProgress steps={documents.onboardingSteps} completed={client.engagement?.completedSteps ?? 0} />
            )}
            {/* One billing card: a client on a plan sees the plan; anyone else sees their latest invoice.
                A one-off invoice still shows in Needs you and Documents. */}
            {plan ? <PlanCard plan={plan} /> : <BillingCard invoice={billingSummary(client, invoices)} documentsHref={`/portal/${client.slug}/documents`} />}
            <SupportCard slug={client.slug} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The soonest report draft still open, if it is also still in the client's list. */
function nextDeadline(data: DashboardData, items: ActionItem[], now: Date, slug: string): Deadline | null {
  const open = data.reports
    .filter((r) => r.dueAt && new Date(r.dueAt).getTime() >= now.getTime())
    .sort((a, b) => a.dueAt!.localeCompare(b.dueAt!));
  for (const r of open) {
    const itemId = reportItemId(r);
    if (!items.some((i) => i.id === itemId)) continue;
    const f = data.findings.find((x) => x.cve === r.cve && (!r.product || x.product === r.product));
    return {
      cve: r.cve,
      kind: r.kind,
      title: r.title,
      // A case, or a draft whose finding has since closed, has no finding to open.
      hasFinding: Boolean(f),
      stage: r.stage,
      dueAt: r.dueAt!,
      itemId,
      component: f?.component,
      product: r.product ?? f?.product,
      exploited: Boolean(f?.exploited),
      needsEvidence: needsExploitEvidence(r),
      gaps: requiredGaps(r.fields),
      draftHref: r.fields?.length ? reportHref(slug, r) : null,
    };
  }
  return null;
}

type LiveInvoice = { slug: string; inv: InvoiceDoc; paidOnline: number };

/** The invoice that matters now: the earliest unpaid one, else the latest. */
function billingSummary(client: Client, invoices: LiveInvoice[]): BillingSummary {
  if (invoices.length === 0) return null;
  const unpaid = invoices.filter((i) => !isSettled(i.inv, i.paidOnline)).sort((a, b) => a.inv.due.localeCompare(b.inv.due));
  const pick = unpaid[0] ?? [...invoices].sort((a, b) => b.inv.issued.localeCompare(a.inv.issued))[0];
  const totals = invoiceBalance(pick.inv, pick.paidOnline);
  const paid = unpaid.length === 0;

  return {
    number: pick.inv.number,
    amount: formatMoney(paid ? totals.total : totals.balanceDue, client.currency),
    due: pick.inv.due,
    paid,
    href: `/portal/${client.slug}/${pick.slug}`,
    payUrl: pick.inv.payUrl,
    slug: client.slug,
    docSlug: pick.slug,
    canPayOnline: clientCanPayOnline(client),
  };
}

/** The plan card's data, when this client is on a plan (config/plans.ts). */
function planBilling(client: Client, billing: Billing, now: Date): PlanBilling | null {
  const sub = client.subscription;
  if (!sub) return null;
  const money = (minor: number) => formatMoney(minor, client.currency);
  const intervals = [DEFAULT_INTERVAL, ...(Object.keys(BILLING_INTERVALS) as BillingInterval[]).filter((k) => k !== DEFAULT_INTERVAL)];
  return {
    slug: client.slug,
    planName: PLANS[sub.plan].name,
    startsOn: sub.startsOn,
    billing,
    options: intervals.map((k) => ({
      value: k,
      label: BILLING_INTERVALS[k].label,
      price: money(periodPrice(sub.plan, k)),
      per: BILLING_INTERVALS[k].per,
    })),
    defaultInterval: DEFAULT_INTERVAL,
    money,
    canPayOnline: clientCanPayOnline(client),
    now,
  };
}
