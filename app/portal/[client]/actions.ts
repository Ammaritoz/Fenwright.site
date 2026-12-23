"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getClient, getDoc } from "@/content/clients";
import type { Client } from "@/content/clients/types";
import { createInvoiceCheckout, returnBaseUrl } from "@/lib/portal/checkout";
import { createBillingPortal, createSubscriptionCheckout } from "@/lib/portal/subscription";
import { BILLING_INTERVALS, type BillingInterval } from "@/config/plans";
import { normalisePasscode, verifyPasscode } from "@/lib/portal/auth";
import {
  SESSION_MAX_AGE_SECONDS,
  sessionCookieName,
  signSession,
  verifySession,
} from "@/lib/portal/cookie";
import {
  getAgreementAcceptance,
  getFeedbackSubmission,
  listReportApprovals,
  logAgreementAcceptance,
  logClientFeedback,
  logCompletion,
  logMessage,
  logReportApproval,
  listMessages,
  type RecheckReason,
} from "@/lib/airtable";
import { MAX_MESSAGE, RECHECK_REASONS, topicBelongs } from "@/lib/portal/messages";
import { getDashboard } from "@/lib/portal/dashboard";
import { attackMessage, attackSchema, attackSms, attackTopic, emergencyPhone, isAttackTopic, noticedTime, onCallPhones, reachUs, utc } from "@/lib/portal/attack-report";
import { sendSms, smsConfigured } from "@/lib/sms";
import { deriveActionItems, reportItemId, reportName } from "@/lib/portal/action-items";
import { approvalState, canApprove, draftHash } from "@/lib/portal/approval";
import { requiredGaps } from "@/lib/portal/draft-gaps";
import { messageEmail, sendPortalEmail } from "@/lib/portal/outbox";
import { inTime } from "@/lib/in-time";
import { rateLimit } from "@/lib/ratelimit";
import { clientIpFromHeaders } from "@/lib/request";
import { errMeta } from "@/lib/log";

export type ActionState = { error?: string; ok?: boolean };

const TRY_AGAIN = "Something went wrong. Refresh and try again.";
const NOT_SAVED = "We could not save that just now. Please try again in a moment.";

/** A URL segment: a client's slug or one of their documents'. */
const slugField = z.string().min(1).max(120);
/** A dashboard item's id or a thread's topic. Long enough for one naming a product. */
const itemIdField = z.string().min(1).max(300);

// --- Shared by every action ----------------------------------------------------

/**
 * The portal session gate, repeated inside the actions that write.
 *
 * middleware.ts gates page requests by URL path, but a server action is
 * dispatched by its action ID and can arrive on a path the middleware does not
 * gate (the unlock page imports this file, and middleware lets /unlock through
 * unauthenticated). A mutation must therefore prove the caller holds a valid
 * session for the tenant it names, rather than rely on the route it came in on.
 * The tenant is the form's `slug`, so the cookie is checked against exactly that
 * slug: a session for client A never authorises a write for client B.
 */
async function signedInClient(slug: string): Promise<{ client: Client } | { client: null; error: string }> {
  const client = getClient(slug);
  if (!client) return { client: null, error: TRY_AGAIN };
  // A missing or short PORTAL_COOKIE_SECRET throws. Fail closed.
  const valid = await verifySession(slug, cookies().get(sessionCookieName(slug))?.value).catch(() => false);
  if (!valid) return { client: null, error: "Your session has ended. Unlock the portal again and retry." };
  return { client };
}

/**
 * Run a write. A failure must reach the client (telling them a contract is
 * signed when no record exists is worse than asking them to click again) and
 * the log, which needs the reason: a renamed Airtable field otherwise looks
 * identical to a network blip.
 */
async function save(what: string, write: Promise<void>, error = NOT_SAVED): Promise<ActionState> {
  try {
    await write;
    return { ok: true };
  } catch (err) {
    console.error(`[fenwright] ${what} failed:`, err instanceof Error ? err.message : errMeta(err));
    return { error };
  }
}

/** A message is saved by now, so the client waits only briefly for our copy. */
const NOTICE_LIMIT_MS = 5000;

/** Email ourselves that a client wrote. Never fails the client's own action: the sweep sends it later. */
async function tellUs(id: string, clientSlug: string, topic: string, recheck: RecheckReason | null = null): Promise<void> {
  const mail = id && messageEmail({ id, clientSlug, topic, author: "Client", recheck });
  if (!mail) return;
  await inTime(sendPortalEmail(mail), NOTICE_LIMIT_MS).catch((err) =>
    console.error("[fenwright] message notice failed:", errMeta(err)),
  );
}

// --- Unlock --------------------------------------------------------------------

/** Only ever redirect to a path inside this client's own portal. */
function safeNext(slug: string, next: string | undefined): string {
  const base = `/portal/${slug}`;
  return next?.startsWith(`${base}/`) ? next : base;
}

const unlockSchema = z.object({
  slug: slugField,
  passcode: z.string().min(1).max(200),
  // Too long to be one of our links: open the portal's home rather than refuse the passcode.
  next: z.string().max(1000).optional().catch(undefined),
});

export async function unlockPortal(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = unlockSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: TRY_AGAIN };
  const { slug, passcode, next } = parsed.data;

  // Keyed on IP and slug together, so one client's visitors cannot lock out another's.
  const ip = clientIpFromHeaders(headers());
  const limit = await rateLimit("portal-unlock", `${slug}:${ip}`, 8, "10 m");
  if (!limit.success) return { error: "Too many attempts. Wait ten minutes and try again." };

  // An unknown slug never gets this far in normal use: the layout 404s first.
  const client = getClient(slug);
  if (!client || !verifyPasscode(normalisePasscode(passcode), client.passcodeHash, client.passcodeSalt)) {
    return { error: "That passcode is not right. Check the message we sent you." };
  }

  cookies().set(sessionCookieName(slug), await signSession(slug), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    // Scoped to this client, so unlocking one portal never unlocks another.
    path: `/portal/${slug}`,
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  redirect(safeNext(slug, next));
}

// --- Agreement and feedback ------------------------------------------------------

const acceptSchema = z.object({
  slug: slugField,
  docSlug: slugField,
  fullName: z.string().trim().min(2, "Type your full name.").max(120),
  confirmed: z.literal("on", { errorMap: () => ({ message: "Tick the box to confirm." }) }),
});

/** Record acceptance of the client agreement. */
export async function acceptAgreement(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = acceptSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form and try again." };

  const { slug, docSlug, fullName } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  // The signature is evidence for one specific agreement document, so the
  // document must exist for this client and actually be an agreement.
  if (getDoc(auth.client, docSlug)?.payload.type !== "agreement") return { error: TRY_AGAIN };

  // One signature per agreement. A second click, a second tab or a forged
  // resubmission must not stack up duplicate legal-evidence rows.
  if (await getAgreementAcceptance(slug, docSlug)) {
    return { error: "This agreement has already been signed. Refresh the page to see the record." };
  }

  return save(
    "agreement acceptance",
    logAgreementAcceptance({
      clientSlug: slug,
      businessName: auth.client.business.name,
      documentSlug: docSlug,
      signatoryName: fullName,
      ip: clientIpFromHeaders(headers()),
      userAgent: headers().get("user-agent") ?? "",
    }),
    "We could not record your acceptance just now. Please try again, or email contact@fenwright.ie and we will sort it.",
  );
}

const feedbackSchema = z.object({
  slug: slugField,
  docSlug: slugField,
  ratings: z.string().max(500).default(""),
  answers: z.string().max(8000).default(""),
  testimonial: z.string().max(2000).default(""),
  name: z.string().max(120).default(""),
});

export async function submitFeedback(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = feedbackSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Check the form and try again." };

  const { slug, docSlug, ratings, answers, testimonial, name } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };
  if (getDoc(auth.client, docSlug)?.payload.type !== "feedback") return { error: TRY_AGAIN };
  // One response per feedback request, so a double click or a second tab does
  // not store the same testimonial twice.
  if (await getFeedbackSubmission(slug, docSlug)) {
    return { error: "We already have your feedback for this. Thank you. Refresh the page to see it." };
  }

  return save(
    "client feedback save",
    logClientFeedback({
      clientSlug: slug,
      businessName: auth.client.business.name,
      documentSlug: docSlug,
      ratings,
      answers,
      testimonial,
      respondentName: name,
    }),
  );
}

// --- Payment ---------------------------------------------------------------------
// redirect() works by throwing, so it must stay outside any try/catch.

const paySchema = z.object({ slug: slugField, docSlug: slugField });

/**
 * Open a Stripe checkout page for the balance on one invoice. The price is
 * never read from the form: it is computed from the invoice in the client file.
 */
export async function startPayment(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = paySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: TRY_AGAIN };

  const { slug, docSlug } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };
  const invoice = getDoc(auth.client, docSlug)?.payload;
  if (invoice?.type !== "invoice") return { error: TRY_AGAIN };

  const returnBase = returnBaseUrl(headers().get("host"));
  const result = await createInvoiceCheckout({ client: auth.client, docSlug, invoice, returnBase });
  if (!result.ok) return { error: result.error };
  redirect(result.url);
}

const subscribeSchema = z.object({
  slug: slugField,
  interval: z.enum(Object.keys(BILLING_INTERVALS) as [BillingInterval, ...BillingInterval[]]),
});

/**
 * "Set up automatic payment". The browser sends only the slug and the interval
 * the client picked; the plan and the price come from the client file and
 * config/plans.ts on the server.
 */
export async function startSubscription(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = subscribeSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "Choose monthly or quarterly." };

  const { slug, interval } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const returnBase = returnBaseUrl(headers().get("host"));
  const result = await createSubscriptionCheckout({ client: auth.client, interval, returnBase });
  if (!result.ok) return { error: result.error };
  redirect(result.url);
}

const billingSchema = z.object({ slug: slugField });

/** "Manage billing": Stripe's own billing page for this client's customer record. */
export async function openBillingPortal(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = billingSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: TRY_AGAIN };
  const auth = await signedInClient(parsed.data.slug);
  if (!auth.client) return { error: auth.error };

  const result = await createBillingPortal({ client: auth.client, returnBase: returnBaseUrl(headers().get("host")) });
  if (!result.ok) return { error: result.error };
  redirect(result.url);
}

// --- Marking things done ------------------------------------------------------------

const doneSchema = z.object({ slug: slugField, itemId: itemIdField });

/**
 * "Mark as done" on a report draft.
 *
 * The item id comes from the browser, so it is checked against the items that
 * are actually open for this client right now: a client cannot write a
 * completion for something that is not theirs, not completable, or invented.
 * It records the client's own statement; it does not file anything.
 */
export async function markItemDone(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = doneSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: TRY_AGAIN };

  const { slug, itemId } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const dashboard = await getDashboard(slug);
  const open = deriveActionItems(auth.client, dashboard.ok ? dashboard.data : null, new Date());
  const item = open.find((i) => i.id === itemId && i.completable);
  if (!item) return { error: "That item is no longer open. Refresh the page." };

  return save(
    "completion save",
    logCompletion({
      clientSlug: slug,
      itemId: item.id,
      kind: item.kind,
      title: item.title,
      ip: clientIpFromHeaders(headers()),
    }),
  );
}

const submittedSchema = z.object({
  slug: slugField,
  itemId: itemIdField,
  confirmed: z.literal("yes"),
});

/**
 * The client says they have submitted a report draft on ENISA's platform.
 *
 * Recorded as a completion against the same id as the dashboard item, so the
 * deadline leaves "Needs you", with a timestamp the report page then shows.
 * Unlike "Mark as done" this accepts an overdue draft too: a late filing still
 * needs recording. The draft must exist in this client's own snapshot.
 */
export async function markReportSubmitted(_prev: ActionState, formData: FormData): Promise<ActionState> {
  if (!formData.get("confirmed")) return { error: "Tick the box to confirm first." };
  const parsed = submittedSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: TRY_AGAIN };

  const { slug, itemId } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const dashboard = await getDashboard(slug);
  const report = dashboard.ok ? dashboard.data.reports.find((r) => reportItemId(r) === itemId) : undefined;
  if (!report) return { error: "That draft is no longer available. Refresh the page." };

  return save(
    "report submission save",
    logCompletion({
      clientSlug: slug,
      itemId,
      kind: "report",
      title: `Submitted ${reportName(report)}`,
      ip: clientIpFromHeaders(headers()),
    }),
  );
}

/** One line of typed text: line breaks and runs of spaces become one space. */
const typedLine = (missing: string) =>
  z
    .string({ required_error: missing })
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(2, missing).max(120));

const approveSchema = z.object({
  slug: slugField,
  itemId: itemIdField,
  hash: z.string().regex(/^[0-9a-f]{64}$/, TRY_AGAIN),
  name: typedLine("Type your full name."),
  role: typedLine("Type your role."),
  approved: z.literal("yes", { errorMap: () => ({ message: "Tick the box to approve." }) }),
});

/**
 * Written approval of a report draft, on the plans where we may submit it.
 *
 * The form's hash says which version the approver was shown. It is only ever
 * compared: what is stored is the hash of the draft in this client's own
 * snapshot right now, so nobody can approve a text they were not looking at.
 */
export async function approveReport(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = approveSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? TRY_AGAIN };

  const { slug, itemId, hash, name, role } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const ip = clientIpFromHeaders(headers());
  const limit = await rateLimit("portal-approve", `${slug}:${ip}`, 20, "1 h");
  if (!limit.success) return { error: "Too many attempts. Your approval is not recorded. Wait a little and try again, or call us." };

  const dashboard = await getDashboard(slug);
  if (!dashboard.ok) return { error: "We could not load the draft just now, so your approval is not recorded. Please try again in a moment." };
  const report = dashboard.data.reports.find((r) => reportItemId(r) === itemId);
  if (!report) return { error: "That draft is no longer available. Refresh the page." };
  if (!canApprove(auth.client, report)) return { error: "This draft is not one you approve here. You submit it yourself." };

  const current = draftHash(report);
  if (hash !== current) return { error: "This draft changed, read it again. Refresh the page to see the new version." };
  if (requiredGaps(report.fields) > 0) {
    return { error: "This draft is still missing facts only you have. Send them to us below, then approve the finished version." };
  }
  if (approvalState(await listReportApprovals(slug), report).status === "current") {
    return { error: "This version is already approved. Refresh the page to see the record." };
  }

  return save(
    "report approval",
    logReportApproval({
      clientSlug: slug,
      businessName: auth.client.business.name,
      itemId,
      hash: current,
      name,
      role,
      ip,
      userAgent: headers().get("user-agent") ?? "",
    }),
    "Your approval is not recorded: we could not save it. Please try again, or call us if the deadline is close.",
  );
}

// --- Messages ------------------------------------------------------------------------

const messageSchema = z.object({
  slug: slugField,
  topic: itemIdField,
  body: z
    .string()
    .trim()
    .min(1, "Write a message first.")
    .max(MAX_MESSAGE, `Keep it under ${MAX_MESSAGE.toLocaleString("en-IE")} characters.`),
});

const answerSchema = z.object({
  slug: slugField,
  itemId: itemIdField,
  body: z
    .string()
    .trim()
    .min(1, "Write your answer first.")
    .max(MAX_MESSAGE, `Keep it under ${MAX_MESSAGE.toLocaleString("en-IE")} characters.`),
});

/**
 * The client answers one of our questions. The answer lands in the finding's
 * thread with the question and every finding it settles, then the question
 * leaves "Needs you". The question must be open in this client's own snapshot.
 */
export async function answerQuestion(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = answerSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const body = parsed.error.issues.find((i) => i.path[0] === "body");
    return { error: body?.message ?? TRY_AGAIN };
  }
  const { slug, itemId, body } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const ip = clientIpFromHeaders(headers());
  const limit = await rateLimit("portal-message", `${slug}:${ip}`, 20, "1 h");
  if (!limit.success) return { error: "That is a lot of messages in a short time. Please wait a little, or book a call." };

  const dashboard = await getDashboard(slug);
  const data = dashboard.ok ? dashboard.data : null;
  const item = deriveActionItems(auth.client, data, new Date()).find((i) => i.kind === "question" && i.id === itemId);
  if (!data || !item?.cves) return { error: "That question is no longer open. Refresh the page." };

  // Prefer a finding the client can open, so they see their answer in its thread.
  const topic = item.cves.find((cve) => topicBelongs(data, cve)) ?? item.cves[0];
  let id = "";
  const sent = await save(
    "answer save",
    logMessage({
      clientSlug: slug,
      topic,
      body: `${item.title}: ${item.question}\nFindings: ${item.cves.join(", ")}\n\nAnswer: ${body}`,
      recheck: null,
      ip,
      clientEmail: auth.client.business.contact.email,
    }).then((saved) => void (id = saved)),
    "We could not send that just now. Please try again in a moment.",
  );
  if (!sent.ok) return sent;

  const [done] = await Promise.all([
    save(
      "completion save",
      logCompletion({ clientSlug: slug, itemId: item.id, kind: item.kind, title: item.title, ip }),
      "We have your answer, but could not take the question off this list. There is no need to send it again.",
    ),
    tellUs(id, slug, topic),
  ]);
  return done;
}

/**
 * A client message on a finding or report thread, optionally asking us to
 * recheck the decision. Rate-limited, and the topic must name a finding or
 * report this client actually has.
 */
export async function postMessage(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let recheck: RecheckReason | null = null;
  if (formData.get("wantsRecheck") === "on") {
    recheck = RECHECK_REASONS.find((r) => r === formData.get("recheck")) ?? null;
    if (!recheck) return { error: "Choose a reason for the recheck." };
  }
  const parsed = messageSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const body = parsed.error.issues.find((i) => i.path[0] === "body");
    return { error: body?.message ?? TRY_AGAIN };
  }
  const { slug, topic, body } = parsed.data;
  const auth = await signedInClient(slug);
  if (!auth.client) return { error: auth.error };

  const ip = clientIpFromHeaders(headers());
  const limit = await rateLimit("portal-message", `${slug}:${ip}`, 20, "1 h");
  if (!limit.success) return { error: "That is a lot of messages in a short time. Please wait a little, or book a call." };

  // Null: we could not look, which is not the same as no such report.
  const belongs = isAttackTopic(topic)
    ? await listMessages(slug).then((all) => all.some((m) => m.topic === topic), () => null)
    : await getDashboard(slug).then((d) => d.ok && topicBelongs(d.data, topic));
  if (belongs === null) return { error: "We could not send that just now. Please try again in a moment." };
  if (!belongs) return { error: "That item is no longer available. Refresh the page." };

  let id = "";
  const sent = await save(
    "message save",
    logMessage({ clientSlug: slug, topic, body, recheck, ip, clientEmail: auth.client.business.contact.email }).then((saved) => void (id = saved)),
    "We could not send that just now. Please try again in a moment.",
  );
  if (sent.ok) await tellUs(id, slug, topic, recheck);
  return sent;
}

// --- A possible attack ------------------------------------------------------------------

export type AttackState = {
  error?: string;
  ok?: boolean;
  /** When we received it, in UTC. */
  at?: string;
  phone?: string;
  /** The details are on record. */
  saved?: boolean;
  /** At least one person on call was texted. */
  texted?: boolean;
};

/** Airtable has no time limit of its own, and nobody under attack should watch a spinner. */
const SAVE_LIMIT_MS = 8000;

/**
 * "I think we've been attacked." Saves the report and texts whoever is on call
 * at the same time, so neither waits for the other or fails because of it. The
 * client is told exactly which of the two worked: believing that someone is on
 * the way when nobody is would cost them the 24 hours.
 */
export async function reportAttack(_prev: AttackState, formData: FormData): Promise<AttackState> {
  const parsed = attackSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? TRY_AGAIN };
  const input = parsed.data;
  const { slug } = input;
  const auth = await signedInClient(slug);
  // Signed out: no on-call number here, because this caller has not shown they are a client.
  if (!auth.client) return { error: `${auth.error} If it can't wait, ${reachUs(null)}.` };
  const reach = reachUs(emergencyPhone());

  const now = new Date();
  const noticed = noticedTime(input, now);
  if (noticed.error) return { error: noticed.error };

  // Enough for someone who keeps adding to what they said. Past that it is a stuck button or a script.
  const ip = clientIpFromHeaders(headers());
  const limit = await rateLimit("portal-attack", `${slug}:${ip}`, 10, "1 h").catch(() => ({ success: true }));
  if (!limit.success) return { error: `You have sent several reports in the last hour, so this one was not sent. Please ${reach} now.` };

  const topic = attackTopic(now, crypto.randomUUID().slice(0, 6));
  const body = attackMessage(input, noticed.text, now);
  const email = auth.client.business.contact.email;
  const phones = smsConfigured() ? onCallPhones() : [];
  if (phones.length === 0) console.error("[fenwright] attack report: no on-call number or Telnyx is not set up");

  const [saved, ...texts] = await Promise.allSettled([
    inTime(logMessage({ clientSlug: slug, topic, body, recheck: null, ip, clientEmail: email }), SAVE_LIMIT_MS),
    ...phones.map((p) => sendSms(p, attackSms(auth.client.business.name, input, noticed.text))),
  ]);
  const texted = texts.some((t) => t.status === "fulfilled");
  if (saved.status === "rejected") console.error("[fenwright] attack report save failed:", errMeta(saved.reason));
  for (const t of texts) if (t.status === "rejected") console.error("[fenwright] attack report text failed:", errMeta(t.reason));
  if (saved.status === "rejected" && !texted) {
    return { error: `Your report did not reach us. Please ${reach} now. What you wrote is still here, so you can also try again.` };
  }

  // Our copy, and their own dated one. The report stands without either.
  if (saved.status === "fulfilled") {
    const receipt = !email ? null : inTime(sendPortalEmail({
      to: email,
      subject: "We received your report of a possible attack",
      body:
        `Hello ${auth.client.business.contact.name},\n\nWe received this through your portal at ${utc(now)}.` +
        `${texted ? " The person on call has been texted and will phone you." : ` Our text to the person on call failed, so please ${reach}.`}` +
        `\n\n${body}\n\nFenwright\n`,
      clientSlug: slug,
      key: `${slug}:${topic}`,
    }), NOTICE_LIMIT_MS).catch((err) => console.error("[fenwright] attack report receipt failed:", errMeta(err)));
    await Promise.all([receipt, tellUs(saved.value, slug, topic)]);
  }
  return { ok: true, at: utc(now), phone: input.phone, saved: saved.status === "fulfilled", texted };
}
