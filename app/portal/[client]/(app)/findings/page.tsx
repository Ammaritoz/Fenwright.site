import Link from "next/link";
import { notFound } from "next/navigation";
import { getClient } from "@/content/clients";
import type { DashboardData, FindingStatus, HardeningCheck } from "@/content/clients/types";
import { getDashboard } from "@/lib/portal/dashboard";
import { formatAgoShort, formatDateTime } from "@/lib/portal/format";
import { colorForProduct, productColor, productLabel } from "@/lib/portal/product-colors";
import { DataUnavailable } from "@/components/portal/dashboard/Widgets";
import { night } from "@/components/portal/night";
import { REPORT_STAGES, REPORT_STAGE_TITLES, reportHref } from "@/lib/portal/action-items";
import { HARDENING_NOTE, hardeningLabel } from "@/lib/portal/hardening";
import { getMessages } from "@/lib/portal/message-data";
import { findingTopic, threadsByTopic } from "@/lib/portal/messages";
import { Thread } from "@/components/portal/Thread";

/**
 * Every open or notable finding, with the written reason behind each
 * decision. Reviewed "not affected" matches that are not on an exploited list
 * are summarised in the count rather than listed (dashboard.py does that
 * filtering), so this page stays about what matters.
 *
 * A table of <details> rows: each opens in place to show the reasoning with
 * no JavaScript, and #CVE links from the dashboard land on the right row.
 */

const STATUS: Record<FindingStatus, { label: string; dot: string; text: string }> = {
  affected: { label: "Affected", dot: "bg-signal-orange", text: "text-night-text" },
  under_investigation: { label: "Being checked", dot: "bg-signal-blue", text: "text-night-text" },
  unassessed: { label: "Queued", dot: "bg-signal-violet", text: "text-night-text" },
  not_affected: { label: "Not affected", dot: "bg-signal-clear", text: "text-night-dim" },
};

// A table only where all of it fits beside the sidebar. Narrower screens get a stacked row, never sideways scrolling.
const COLS = "xl:grid-cols-[10.5rem_minmax(12rem,1.6fr)_7rem_6rem_9rem_3.5rem_1rem] xl:gap-4";

function Products({ data }: { data: DashboardData }) {
  return (
    <section aria-label="Products in scope" className={`${night.panel} grid sm:grid-cols-2 lg:grid-cols-3`}>
      {data.products.map((p, i) => (
        <div
          key={productLabel(p)}
          className="border-night-line px-5 py-4 sm:px-6 [&:not(:last-child)]:border-b sm:[&:not(:last-child)]:border-b-0 sm:[&:not(:last-child)]:border-r"
        >
          <p className="flex items-center gap-2 text-[0.86rem] text-night-text">
            <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full" style={{ background: productColor(i) }} />
            {p.name} <span className="text-night-mute">{p.version}</span>
          </p>
          <p className="mt-1.5 font-mono text-[0.72rem] text-night-mute">
            {p.components.toLocaleString("en-IE")} components · scanned {formatDateTime(p.lastScanned)}
          </p>
        </div>
      ))}
    </section>
  );
}

const HARDENING_DOT: Record<HardeningCheck["state"], string> = {
  gap: "bg-signal-orange",
  ask: "bg-signal-amber",
  clear: "bg-signal-clear",
};

/** What the firmware's own files say about passwords, debug access and updates. Hidden until a product has checks. */
function LockedDown({ data }: { data: DashboardData }) {
  const checked = data.products.flatMap((p, i) => (p.hardening?.length ? [{ p, i, checks: p.hardening }] : []));
  if (checked.length === 0) return null;
  return (
    <section className={`${night.panel} overflow-hidden`} aria-labelledby="hardening-title">
      <div className="px-5 pb-4 pt-4 sm:px-6">
        <h2 id="hardening-title" className={night.h2}>
          How it is locked down
        </h2>
        <p className="mt-1.5 text-[0.8rem] text-night-mute">{HARDENING_NOTE}</p>
      </div>
      {checked.map(({ p, i, checks }) => (
        <div key={productLabel(p)} className="border-t border-night-rule px-5 py-4 sm:px-6">
          <h3 className="flex items-center gap-2 font-ui text-[0.86rem] font-normal text-night-text">
            <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full" style={{ background: productColor(i) }} />
            {p.name} <span className="text-night-mute">{p.version}</span>
          </h3>
          <ul className="mt-3 space-y-4">
            {checks.map((c) => (
              <li key={c.key} className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_7rem_minmax(0,1fr)]">
                <span className="text-[0.84rem] text-night-text">{c.title}</span>
                <span className="inline-flex items-center gap-2 self-start text-[0.82rem] text-night-text">
                  <span aria-hidden="true" className={`h-2 w-2 rounded-sm ${HARDENING_DOT[c.state]}`} />
                  {hardeningLabel(c)}
                </span>
                <div className="min-w-0 text-[0.84rem] leading-relaxed text-night-dim">
                  <p>{c.detail}</p>
                  {c.evidence.length > 0 && (
                    <p className="mt-1 break-words font-mono text-[0.72rem] text-night-mute">Seen: {c.evidence.join(", ")}</p>
                  )}
                  <p className="mt-1 font-mono text-[0.72rem] text-night-mute">Checked {formatDateTime(c.checkedAt)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

/** Matches that are not closed as "not affected". */
function openCount(data: DashboardData): number {
  return Math.max(0, data.totals.matches - data.totals.notAffected);
}

/**
 * The pipeline caps the findings list (most serious first), and lists a "not
 * affected" one only when it is notable. What is open or closed but not listed
 * is counted, rather than letting a client think the list is everything.
 */
function unlisted(data: DashboardData): { open: number; closed: number } {
  const listedClosed = data.findings.filter((f) => f.status === "not_affected").length;
  return {
    open: Math.max(0, openCount(data) - (data.findings.length - listedClosed)),
    closed: Math.max(0, data.totals.notAffected - listedClosed),
  };
}

export default async function FindingsPage({
  params,
  searchParams,
}: {
  params: { client: string };
  searchParams?: { open?: string };
}) {
  const client = getClient(params.client);
  if (!client) notFound();

  const [result, messages] = await Promise.all([getDashboard(client.slug), getMessages(client.slug)]);
  const threads = threadsByTopic(messages);
  const now = new Date();
  const hidden = result.ok ? unlisted(result.data) : { open: 0, closed: 0 };

  return (
    <div className="mx-auto max-w-[76rem]">
      <header className="mb-7">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <h1 className={night.h1}>Findings</h1>
          {result.ok && (
            <p className="font-mono text-[0.75rem] text-night-mute">
              {result.data.totals.components.toLocaleString("en-IE")} components ·{" "}
              {result.data.totals.matches.toLocaleString("en-IE")} matches to date
            </p>
          )}
        </div>
        <p className="mt-3 max-w-2xl text-[0.86rem] leading-relaxed text-night-dim">
          Each vulnerability that matched a component in your products, what we decided, and why. Nothing is
          submitted without your approval.
        </p>
      </header>

      {!result.ok ? (
        <DataUnavailable reason={result.reason} />
      ) : (
        <div className="space-y-4">
          <section className={`${night.panel} overflow-hidden`} aria-labelledby="findings-title">
            <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-3 pt-4 sm:px-6">
              <h2 id="findings-title" className={night.h2}>
                Open and notable
              </h2>
              <span className="font-mono text-[0.75rem] text-night-mute">
                {result.data.findings.length.toLocaleString("en-IE")}
                {hidden.open > 0 ? ` of ${(result.data.findings.length + hidden.open).toLocaleString("en-IE")}` : ""}
              </span>
            </div>

            {result.data.findings.length === 0 ? (
              <p className="border-t border-night-rule px-5 py-5 text-[0.84rem] text-night-mute sm:px-6">No open findings.</p>
            ) : (
              <div>
                <div>
                  <div
                    aria-hidden="true"
                    className={`hidden items-center xl:grid ${COLS} border-t border-night-rule px-5 py-2.5 text-[0.75rem] text-night-mute sm:px-6`}
                  >
                    <span>CVE</span>
                    <span>Component</span>
                    <span>CVSS</span>
                    <span>Exploited</span>
                    <span>Status</span>
                    <span className="text-right">Decided</span>
                    <span />
                  </div>
                  <ul>
                    {result.data.findings.map((f, i, all) => {
                      // The same CVE can match several products. Links go to the first.
                      const first = all.findIndex((x) => x.cve === f.cve) === i;
                      const st = STATUS[f.status];
                      const dot = colorForProduct(result.data, f.product);
                      const thread = threads.get(findingTopic(f.cve));
                      const drafts = REPORT_STAGES.flatMap(
                        (s) =>
                          result.data.reports.find(
                            (r) => r.cve === f.cve && r.stage === s && r.fields?.length && (!r.product || r.product === f.product),
                          ) ?? [],
                      );
                      return (
                        <li key={`${f.cve}-${f.component}-${f.product}`} id={first ? f.cve : undefined} className="scroll-mt-24 border-t border-night-rule">
                          <details className="group open:bg-night-raised/50" open={searchParams?.open === f.cve || undefined}>
                            <summary
                              className={`grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-3 gap-y-2 ${COLS} cursor-pointer list-none px-5 py-3.5 hover:bg-night-raised/40 sm:px-6 [&::-webkit-details-marker]:hidden`}
                            >
                              <span className="font-mono text-[0.82rem] text-night-text">{f.cve}</span>
                              <span className="order-last col-span-3 min-w-0 text-[0.86rem] text-night-text xl:order-none xl:col-span-1 xl:truncate">
                                {f.component}
                                <span className="ml-2 inline-flex items-center gap-1.5 text-night-mute">
                                  {dot && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: dot }} />}
                                  {f.product}
                                </span>
                                <span className="mt-1 block font-mono text-[0.72rem] text-night-mute xl:hidden">
                                  {f.cvss === null ? "No CVSS score" : `CVSS ${f.cvss.toFixed(1)}`}
                                  {f.exploited && <span className="text-signal-amber"> · Exploited</span>}
                                  {f.reviewed && f.decidedAt && ` · decided ${formatAgoShort(f.decidedAt, now)} ago`}
                                </span>
                              </span>
                              <span className="hidden items-center gap-2 xl:flex">
                                <span className="font-mono text-[0.78rem] text-night-text">
                                  <span className="sr-only">CVSS </span>
                                  {f.cvss === null ? "–" : f.cvss.toFixed(1)}
                                </span>
                                {f.cvss !== null && (
                                  <span aria-hidden="true" className="h-[3px] flex-1 overflow-hidden rounded-full bg-night-edge">
                                    <span className="block h-full bg-night-dim" style={{ width: `${Math.min(100, f.cvss * 10)}%` }} />
                                  </span>
                                )}
                              </span>
                              <span className={`hidden font-mono text-[0.72rem] xl:inline ${f.exploited ? "text-signal-amber" : "text-night-faint"}`}>
                                {f.exploited ? "Exploited" : <span aria-label="Not on an exploited list">–</span>}
                              </span>
                              <span className={`inline-flex items-center gap-2 text-[0.82rem] ${st.text}`}>
                                <span aria-hidden="true" className={`h-2 w-2 rounded-sm ${st.dot}`} />
                                {st.label}
                                {thread?.openRecheck && <span className="text-[0.72rem] text-signal-blue">· recheck</span>}
                                {!thread?.openRecheck && thread?.last.author === "Fenwright" && (
                                  <span className="text-[0.72rem] text-signal-mint">· reply</span>
                                )}
                              </span>
                              <span className="hidden text-right font-mono text-[0.72rem] text-night-mute xl:inline">
                                {f.reviewed && f.decidedAt ? formatAgoShort(f.decidedAt, now) : "–"}
                              </span>
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="none"
                                aria-hidden="true"
                                className="text-night-faint transition-transform group-open:rotate-180"
                              >
                                <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            </summary>
                            <div className="grid gap-6 px-5 pb-5 pt-1 sm:px-6 md:grid-cols-[minmax(0,2fr)_minmax(14rem,1fr)] xl:pl-[13.5rem]">
                              <div>
                                <p className={night.label}>Why</p>
                                <p className="mt-2 text-[0.88rem] leading-relaxed text-night-text/90">
                                  {f.reasoning ??
                                    (f.justification
                                      ? f.justification.replace(/_/g, " ")
                                      : f.status === "unassessed"
                                        ? "Not assessed yet. It is in the queue."
                                        : "We are checking this one. The answer appears here once one of us has reviewed it.")}
                                </p>
                                {drafts.length > 0 && (
                                  <div className="mt-4 flex flex-wrap gap-2">
                                    {drafts.map((r) => (
                                      <Link key={r.stage} href={reportHref(client.slug, r)} className={night.btn}>
                                        {REPORT_STAGE_TITLES[r.stage]} draft
                                      </Link>
                                    ))}
                                  </div>
                                )}
                                <div className="mt-6 border-t border-night-rule pt-5">
                                  <Thread slug={client.slug} topic={findingTopic(f.cve)} thread={thread} allowRecheck />
                                </div>
                              </div>
                              <dl className="grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-2 text-[0.8rem]">
                                <dt className="text-night-mute">Review</dt>
                                <dd>{f.reviewed ? "Reviewed by us" : "Draft, awaiting our review"}</dd>
                                {f.decidedAt && (
                                  <>
                                    <dt className="text-night-mute">{f.reviewed ? "Decided" : "Updated"}</dt>
                                    <dd className="font-mono">{formatDateTime(f.decidedAt)}</dd>
                                  </>
                                )}
                                {f.justification && (
                                  <>
                                    <dt className="text-night-mute">VEX reason</dt>
                                    <dd className="font-mono text-[0.75rem]">{f.justification}</dd>
                                  </>
                                )}
                              </dl>
                            </div>
                          </details>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-night-rule px-5 py-3.5 text-[0.8rem] text-night-mute sm:px-6">
              <span>
                {hidden.closed.toLocaleString("en-IE")} more matches checked and closed as not affecting your
                products.
              </span>
              {hidden.open > 0 && (
                <span>{hidden.open.toLocaleString("en-IE")} more open ones appear here as we work through them.</span>
              )}
            </div>
          </section>

          <LockedDown data={result.data} />

          {result.data.products.length > 0 && <Products data={result.data} />}
        </div>
      )}
    </div>
  );
}
