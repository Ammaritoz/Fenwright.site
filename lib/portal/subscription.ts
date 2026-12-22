import "server-only";
import type { Client } from "@/content/clients/types";
import { BILLING_INTERVALS, OVERDUE, PLANS, periodPrice, type BillingInterval, type PlanId } from "@/config/plans";
import {
  BILLING_HOST,
  CHECKOUT_HOST,
  PAGE_FAILED,
  StripeError,
  checkoutSessions,
  logStripeFailure,
  stripe,
  stripeKey,
  stripePage,
  type CheckoutResult,
} from "@/lib/portal/stripe";

/**
 * Automatic billing for a client on a plan (config/plans.ts).
 *
 * The client chooses monthly or quarterly in the portal and saves a card or
 * SEPA direct debit on a Stripe Checkout page in subscription mode. From then
 * on Stripe makes every invoice, collects it, retries a failed charge and
 * emails the receipt. Nobody generates an invoice by hand.
 *
 * Each plan and interval is a real Stripe Price (found by lookup key, made on
 * first use), so Stripe's own billing page can let the client switch between
 * monthly and quarterly. A Sprint credit (Services Agreement 4.4) goes on the
 * Stripe customer as a credit balance, which Stripe takes off each invoice
 * until it is used up.
 *
 * The portal reads the state straight from Stripe on each visit (cached a few
 * seconds), so there is no webhook or database to keep in step. The
 * subscription is found through the completed Checkout Session tagged with the
 * client's slug: listing sessions is immediately consistent, so the card
 * updates the moment the client returns.
 *
 * Same safety rules as checkout.ts: prices come from config/plans.ts on the
 * server, never from the browser, and only a signed-in client reaches the actions.
 *
 * Stripe key permissions this needs: Checkout Sessions write, Customers write,
 * Products write, Prices write, Subscriptions read, Invoices read, Customer
 * portal write.
 */

const DAY = 86_400_000;
const CACHE_MS = 10_000;

type SubscriptionInvoice = {
  number: string | null;
  amount: number;
  status: "paid" | "open" | "void" | "uncollectible" | "draft";
  created: string;
  periodStart: string | null;
  periodEnd: string | null;
  hostedUrl: string | null;
  pdfUrl: string | null;
};

export type Billing =
  | { state: "unavailable" }
  | { state: "not-set-up" }
  | {
      /** "past-due" once a charge has failed or an invoice is past its due date. */
      state: "active" | "past-due" | "ended";
      interval: BillingInterval | null;
      amount: number;
      /** When Stripe next charges, or null once it has ended. */
      nextChargeAt: string | null;
      endsAt: string | null;
      customer: string;
      /** Sprint credit not yet used, in minor units. */
      creditLeft: number;
      invoices: SubscriptionInvoice[];
      /**
       * The oldest invoice not yet collected, with the dates the overdue rule
       * gives. A direct debit takes days to collect, so this alone does not mean
       * anything went wrong: see state.
       */
      overdue: { invoice: SubscriptionInvoice; dueAt: string; warnAt: string; pauseAt: string; paused: boolean } | null;
    };

const cache = new Map<string, { at: number; value: Billing }>();

const iso = (sec: number | null | undefined) => (sec ? new Date(sec * 1000).toISOString() : null);

/** The overdue dates for an uncollected invoice (Services Agreement 4.3, 4.5). */
export function overdueDates(createdIso: string) {
  const created = Date.parse(createdIso);
  const due = created + OVERDUE.dueDays * DAY;
  const pause = due + OVERDUE.pauseAfterDays * DAY;
  return {
    dueAt: new Date(due).toISOString(),
    warnAt: new Date(pause - OVERDUE.warnDaysBefore * DAY).toISOString(),
    pauseAt: new Date(pause).toISOString(),
  };
}

type StripeSub = {
  id: string;
  status: string;
  customer: string;
  cancel_at?: number | null;
  ended_at?: number | null;
  current_period_end?: number;
  items?: { data?: { current_period_end?: number; price?: { unit_amount?: number; recurring?: { interval?: string; interval_count?: number } } }[] };
};

type StripeInvoice = {
  number: string | null;
  amount_due: number;
  status: SubscriptionInvoice["status"];
  created: number;
  period_start?: number;
  period_end?: number;
  hosted_invoice_url?: string | null;
  invoice_pdf?: string | null;
  lines?: { data?: { period?: { start?: number; end?: number } }[] };
};

function intervalOf(sub: StripeSub): BillingInterval | null {
  const months = sub.items?.data?.[0]?.price?.recurring?.interval_count ?? 0;
  const found = (Object.keys(BILLING_INTERVALS) as BillingInterval[]).find((k) => BILLING_INTERVALS[k].months === months);
  return found ?? null;
}

/** The newest subscription this client set up through the portal, if any. */
async function findSubscriptionId(client: Client): Promise<string | null> {
  for await (const s of checkoutSessions({ status: "complete" })) {
    if (s.mode === "subscription" && s.subscription && s.metadata?.fenwright_client === client.slug) return s.subscription;
  }
  return null;
}

function toInvoice(i: StripeInvoice): SubscriptionInvoice {
  const period = i.lines?.data?.[0]?.period;
  return {
    number: i.number,
    amount: i.amount_due,
    status: i.status,
    created: iso(i.created)!,
    periodStart: iso(period?.start ?? i.period_start),
    periodEnd: iso(period?.end ?? i.period_end),
    hostedUrl: i.hosted_invoice_url ?? null,
    pdfUrl: i.invoice_pdf ?? null,
  };
}

async function readBilling(client: Client, now: Date): Promise<Billing> {
  const id = await findSubscriptionId(client);
  if (!id) return { state: "not-set-up" };

  const sub = await stripe<StripeSub>(`/subscriptions/${encodeURIComponent(id)}`);
  const [list, customer] = await Promise.all([
    stripe<{ data?: StripeInvoice[] }>(`/invoices?${new URLSearchParams({ subscription: id, limit: "12" })}`),
    stripe<{ balance?: number }>(`/customers/${encodeURIComponent(sub.customer)}`).catch(() => ({ balance: 0 })),
  ]);
  const invoices = (list.data ?? [])
    // A €0 invoice is Stripe's record of the set-up before the start date, not a bill.
    .filter((i) => i.amount_due > 0 && i.status !== "draft")
    .map(toInvoice);

  const owing = invoices.filter((i) => i.status === "open").sort((a, b) => a.created.localeCompare(b.created))[0];
  const dates = owing && overdueDates(owing.created);
  const passed = (at: string) => now.getTime() >= Date.parse(at);

  const ended = ["canceled", "incomplete_expired"].includes(sub.status);
  const pastDue = ["past_due", "unpaid"].includes(sub.status) || Boolean(dates && passed(dates.dueAt));
  const item = sub.items?.data?.[0];
  return {
    state: ended ? "ended" : pastDue ? "past-due" : "active",
    interval: intervalOf(sub),
    amount: item?.price?.unit_amount ?? 0,
    nextChargeAt: ended || sub.cancel_at ? null : iso(item?.current_period_end ?? sub.current_period_end),
    endsAt: iso(sub.ended_at ?? sub.cancel_at),
    customer: sub.customer,
    creditLeft: Math.max(0, -(customer.balance ?? 0)),
    invoices,
    overdue: dates ? { invoice: owing, ...dates, paused: passed(dates.pauseAt) } : null,
  };
}

/**
 * What the client's automatic billing looks like right now. Fails soft: any
 * Stripe problem gives "unavailable" and never blocks the page.
 */
export async function getBilling(client: Client, now = new Date()): Promise<Billing> {
  if (!client.subscription) return { state: "not-set-up" };
  if (!stripeKey()) return { state: "unavailable" };

  const hit = cache.get(client.slug);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const value = await readBilling(client, now);
    cache.set(client.slug, { at: Date.now(), value });
    return value;
  } catch (err) {
    logStripeFailure("billing lookup", err);
    return { state: "unavailable" };
  }
}

// --- Stripe objects this module owns -----------------------------------------

const productId = (plan: PlanId) => `fenwright-${plan}`;
const lookupKey = (plan: PlanId, interval: BillingInterval, currency: string) => `${plan}-${interval}-${currency.toLowerCase()}`;
const priceCache = new Map<string, string>();

/** The Stripe Product for a plan, made once with a fixed id. */
async function ensureProduct(plan: PlanId): Promise<string> {
  const id = productId(plan);
  try {
    await stripe(`/products/${id}`);
  } catch (err) {
    if (!(err instanceof StripeError) || err.status !== 404) throw err;
    await stripe(
      "/products",
      new URLSearchParams({ id, name: PLANS[plan].name, description: PLANS[plan].description, "metadata[fenwright_plan]": plan }),
    );
  }
  return id;
}

/**
 * The Stripe Price for a plan at an interval, by lookup key. Made on first use;
 * if the plan's price in config/plans.ts changes, a new Price takes the lookup
 * key over, and existing subscriptions keep theirs until changed.
 */
async function ensurePrice(plan: PlanId, interval: BillingInterval, currency: string): Promise<string> {
  const lk = lookupKey(plan, interval, currency);
  const cached = priceCache.get(lk);
  if (cached) return cached;
  const amount = periodPrice(plan, interval);
  const found = await stripe<{ data?: { id: string; unit_amount?: number }[] }>(
    `/prices?${new URLSearchParams({ "lookup_keys[]": lk, active: "true", limit: "1" })}`,
  );
  let id = found.data?.[0] && found.data[0].unit_amount === amount ? found.data[0].id : null;
  if (!id) {
    const product = await ensureProduct(plan);
    const made = await stripe<{ id: string }>(
      "/prices",
      new URLSearchParams({
        product,
        currency: currency.toLowerCase(),
        unit_amount: String(amount),
        "recurring[interval]": "month",
        "recurring[interval_count]": String(BILLING_INTERVALS[interval].months),
        lookup_key: lk,
        transfer_lookup_key: "true",
        nickname: `${PLANS[plan].name}, ${BILLING_INTERVALS[interval].label.toLowerCase()}`,
      }),
    );
    id = made.id;
  }
  priceCache.set(lk, id);
  return id;
}

/**
 * This client's Stripe customer, made once and tagged with their slug. A Sprint
 * credit is added as a credit balance once: the customer's metadata records it,
 * so going back to checkout again can never add it twice.
 */
async function ensureCustomer(client: Client): Promise<string> {
  const email = client.business.contact.email;
  const credit = client.subscription?.sprintCredit ?? 0;
  let mine: { id: string; metadata?: Record<string, string> } | undefined;
  if (email) {
    const list = await stripe<{ data?: { id: string; metadata?: Record<string, string> }[] }>(
      `/customers?${new URLSearchParams({ email, limit: "20" })}`,
    );
    mine = list.data?.find((c) => c.metadata?.fenwright_client === client.slug);
  }
  if (!mine) {
    const body = new URLSearchParams({ name: client.business.name, "metadata[fenwright_client]": client.slug });
    if (email) body.set("email", email);
    mine = await stripe<{ id: string }>("/customers", body);
  }
  if (credit > 0 && !mine.metadata?.fenwright_sprint_credit) {
    const path = `/customers/${encodeURIComponent(mine.id)}`;
    await stripe(
      `${path}/balance_transactions`,
      new URLSearchParams({
        amount: String(-credit),
        currency: client.currency.toLowerCase(),
        description: "Readiness Sprint fee credited against Core (Services Agreement 4.4)",
      }),
    );
    await stripe(path, new URLSearchParams({ "metadata[fenwright_sprint_credit]": String(credit) }));
  }
  return mine.id;
}

const PORTAL_TAG = "fenwright-v1";
let portalConfig: string | null = null;

/**
 * Stripe's billing page, set up for our plans: the client can switch between
 * monthly and quarterly, change their card or direct debit, update billing
 * details and download invoices. They cannot cancel there: ending Core goes by
 * written notice under the agreement. A switch to monthly waits for the end of
 * the period already paid for; a switch to quarterly starts now, with the
 * unused part credited (Services Agreement 4.3).
 */
async function ensurePortalConfig(): Promise<string> {
  if (portalConfig) return portalConfig;
  const list = await stripe<{ data?: { id: string; metadata?: Record<string, string> }[] }>(
    "/billing_portal/configurations?active=true&limit=100",
  );
  const existing = list.data?.find((c) => c.metadata?.fenwright === PORTAL_TAG);
  if (existing) return (portalConfig = existing.id);

  const body = new URLSearchParams({
    "business_profile[headline]": "Fenwright billing",
    "features[payment_method_update][enabled]": "true",
    "features[invoice_history][enabled]": "true",
    "features[customer_update][enabled]": "true",
    "features[customer_update][allowed_updates][0]": "email",
    "features[customer_update][allowed_updates][1]": "address",
    "features[customer_update][allowed_updates][2]": "tax_id",
    "features[subscription_cancel][enabled]": "false",
    "features[subscription_update][enabled]": "true",
    "features[subscription_update][default_allowed_updates][0]": "price",
    "features[subscription_update][proration_behavior]": "always_invoice",
    "features[subscription_update][schedule_at_period_end][conditions][0][type]": "shortening_interval",
    "metadata[fenwright]": PORTAL_TAG,
  });
  for (const [i, plan] of (Object.keys(PLANS) as PlanId[]).entries()) {
    const field = `features[subscription_update][products][${i}]`;
    body.set(`${field}[product]`, await ensureProduct(plan));
    for (const [j, interval] of (Object.keys(BILLING_INTERVALS) as BillingInterval[]).entries()) {
      body.set(`${field}[prices][${j}]`, await ensurePrice(plan, interval, "eur"));
    }
  }
  const made = await stripe<{ id: string }>("/billing_portal/configurations", body);
  return (portalConfig = made.id);
}

/**
 * A Stripe Checkout page that sets up the client's plan at the interval they
 * chose. Before the start date it only saves the payment method: the first
 * charge lands on `startsOn` (billing anchor, no proration).
 */
export async function createSubscriptionCheckout(input: {
  client: Client;
  interval: BillingInterval;
  returnBase: string;
  now?: Date;
}): Promise<CheckoutResult> {
  const { client, interval, returnBase } = input;
  const now = input.now ?? new Date();
  if (!stripeKey()) return { ok: false, error: "Online payment is not set up yet. Please email us." };
  if (client.onlinePayment === false || !client.subscription) {
    return { ok: false, error: "Automatic payment is not available for this account. Please email us." };
  }

  const existing = await getBilling(client, now);
  if (existing.state === "unavailable") return { ok: false, error: PAGE_FAILED };
  if (existing.state === "active" || existing.state === "past-due") {
    return { ok: false, error: "Automatic payment is already set up for this account." };
  }

  const plan = PLANS[client.subscription.plan];
  const back = `${returnBase}/portal/${client.slug}`;
  let price: string;
  let customer: string;
  try {
    price = await ensurePrice(client.subscription.plan, interval, client.currency);
    customer = await ensureCustomer(client);
  } catch (err) {
    logStripeFailure("subscription setup", err);
    return { ok: false, error: PAGE_FAILED };
  }

  const form = new URLSearchParams({
    mode: "subscription",
    customer,
    "line_items[0][quantity]": "1",
    "line_items[0][price]": price,
    success_url: `${back}?billing=ready`,
    cancel_url: `${back}?billing=cancelled`,
    client_reference_id: client.slug,
    "metadata[fenwright_client]": client.slug,
    "metadata[fenwright_plan]": client.subscription.plan,
    "subscription_data[metadata][fenwright_client]": client.slug,
    "subscription_data[metadata][fenwright_plan]": client.subscription.plan,
    "subscription_data[description]": `${plan.description}, ${client.business.name}`,
  });

  // Nothing is charged before the Monitoring Start Date (Services Agreement 4.3).
  // Within one billing period, a billing anchor ("€0 due today, then ..."). Stripe
  // refuses an anchor further off than that, so beyond it the wait is a trial,
  // which Stripe labels "free"; the note under the button says what it is.
  // Closer than 48 hours, billing simply starts now.
  const start = Date.parse(`${client.subscription.startsOn}T00:00:00Z`);
  if (Number.isFinite(start) && start - now.getTime() > 2 * DAY) {
    const at = String(Math.floor(start / 1000));
    if (start - now.getTime() < BILLING_INTERVALS[interval].months * 28 * DAY) {
      form.set("subscription_data[billing_cycle_anchor]", at);
      form.set("subscription_data[proration_behavior]", "none");
    } else {
      form.set("subscription_data[trial_end]", at);
    }
    const when = new Date(start).toLocaleDateString("en-IE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    form.set(
      "custom_text[submit][message]",
      `Monitoring starts on ${when} and the first payment is taken then, under your agreement. Until then we are onboarding your products.`,
    );
  }

  try {
    const url = await stripePage("/checkout/sessions", form, CHECKOUT_HOST);
    cache.delete(client.slug);
    return { ok: true, url };
  } catch (err) {
    logStripeFailure("subscription checkout", err);
    return { ok: false, error: PAGE_FAILED };
  }
}

/** Stripe's own billing page: switch monthly or quarterly, change the card or direct debit, see invoices. */
export async function createBillingPortal(input: { client: Client; returnBase: string }): Promise<CheckoutResult> {
  const billing = await getBilling(input.client);
  if (billing.state === "unavailable") return { ok: false, error: PAGE_FAILED };
  if (!("customer" in billing)) return { ok: false, error: "Automatic payment is not set up for this account yet." };
  try {
    const configuration = await ensurePortalConfig();
    const url = await stripePage(
      "/billing_portal/sessions",
      new URLSearchParams({ customer: billing.customer, configuration, return_url: `${input.returnBase}/portal/${input.client.slug}` }),
      BILLING_HOST,
    );
    cache.delete(input.client.slug);
    return { ok: true, url };
  } catch (err) {
    logStripeFailure("billing portal", err);
    return { ok: false, error: "We could not open the billing page just now. Please email us." };
  }
}

// --- Payment status for the pause rule ----------------------------------------

export type PaymentStatus = {
  slug: string;
  /** ok: nothing overdue. warn: inside the 7 days before the pause. paused: past the pause date. */
  state: "ok" | "warn" | "paused" | "unknown";
  pauseAt: string | null;
  invoice: { number: string | null; amount: number; hostedUrl: string | null } | null;
};

/**
 * Where a client stands under the pause rule (Services Agreement 4.5), for the
 * daily notices job and for fenwright-watch. "unknown" when Stripe cannot be
 * read: callers must treat that as not paused, so our own outage never stops
 * monitoring.
 */
export async function paymentStatus(client: Client, now = new Date()): Promise<PaymentStatus> {
  const b = await getBilling(client, now);
  if (b.state === "unavailable") return { slug: client.slug, state: "unknown", pauseAt: null, invoice: null };
  if (!("overdue" in b) || !b.overdue) return { slug: client.slug, state: "ok", pauseAt: null, invoice: null };
  const o = b.overdue;
  const state = o.paused ? "paused" : now.getTime() >= Date.parse(o.warnAt) ? "warn" : "ok";
  return {
    slug: client.slug,
    state,
    pauseAt: o.pauseAt,
    invoice: { number: o.invoice.number, amount: o.invoice.amount, hostedUrl: o.invoice.hostedUrl },
  };
}
