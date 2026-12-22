import "server-only";
import type { Client, InvoiceDoc } from "@/content/clients/types";
import { site } from "@/config/site";
import { VAT_RATE, invoiceTotals } from "@/lib/portal/format";
import {
  CHECKOUT_HOST,
  PAGE_FAILED,
  checkoutSessions,
  logStripeFailure,
  stripeKey,
  stripePage,
  type CheckoutResult,
} from "@/lib/portal/stripe";

/**
 * Pay an invoice online, without a per-customer command.
 *
 * `npm run stripe:invoice` makes a Stripe-hosted invoice and prints a link that
 * has to be pasted into the client's file. That does not scale past a handful of
 * clients. This does the same job on demand: when a signed-in client presses
 * "Pay online", the server builds a Stripe Checkout page for exactly the balance
 * still owing on that invoice.
 *
 * What makes this safe:
 *  - The amount is computed here from the invoice in the client file, using the
 *    same arithmetic as the invoice page. Nothing about the price comes from
 *    the browser.
 *  - Only a client with a valid portal session reaches it (see startPayment in
 *    app/portal/[client]/actions.ts).
 *
 * It does NOT mark the invoice paid. A paid flag is still set in the client file
 * (or by a future webhook); this only collects the money.
 */

export function onlinePaymentAvailable(): boolean {
  return Boolean(stripeKey());
}

/** Online payment is set up AND this client is allowed to use it (see Client.onlinePayment). */
export function clientCanPayOnline(client: Pick<Client, "onlinePayment">): boolean {
  return client.onlinePayment !== false && onlinePaymentAvailable();
}

/** Where Stripe sends the client back to. Fixed in production, never request-derived there. */
export function returnBaseUrl(requestHost: string | null): string {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, "");
  if (process.env.NODE_ENV !== "production" && requestHost) return `http://${requestHost}`;
  return "https://www.fenwright.ie";
}

/** The invoice's totals once money already received (file and Stripe) is taken off. */
export function invoiceBalance(invoice: InvoiceDoc, paidOnline = 0) {
  return invoiceTotals(invoice.lines, {
    vatRate: site.legal.vatNumber ? VAT_RATE : null,
    amountPaid: (invoice.amountPaid ?? 0) + paidOnline,
  });
}

/** True once the invoice is flagged paid in the client file or fully covered. */
export function isSettled(invoice: InvoiceDoc, paidOnline = 0): boolean {
  return Boolean(invoice.paid) || invoiceBalance(invoice, paidOnline).balanceDue <= 0;
}

type OnlinePayments = {
  /** Collected so far, minor units. */
  paid: number;
  /** A bank debit was authorised but the money has not arrived yet (it can take days). */
  pending: boolean;
};

const paymentsCache = new Map<string, { at: number; value: OnlinePayments }>();
const CACHE_MS = 15_000;
const DAY = 86_400_000;

/**
 * What Stripe has for this invoice. Throws when Stripe cannot be read.
 *
 * Stripe is the record of a card payment, so the portal asks it rather than
 * waiting for someone to edit a flag in the client file: it goes through recent
 * Checkout Sessions tagged with this client and invoice number
 * (createInvoiceCheckout puts both in the session metadata). Cached for a few
 * seconds so the dashboard and the invoice do not each call Stripe.
 */
async function onlinePayments(client: Client, invoice: InvoiceDoc): Promise<OnlinePayments> {
  const cacheKey = `${client.slug}:${invoice.number}`;
  const hit = paymentsCache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  // Look back to just before the invoice was issued, but never from the future
  // (the worked example's dates are ahead of today).
  const issued = Date.parse(`${invoice.issued}T00:00:00Z`);
  const since = Math.floor((Math.min(Number.isFinite(issued) ? issued : Date.now(), Date.now()) - 3 * DAY) / 1000);

  const value: OnlinePayments = { paid: 0, pending: false };
  for await (const s of checkoutSessions({ "created[gte]": String(since) })) {
    const ours =
      s.currency?.toLowerCase() === client.currency.toLowerCase() &&
      s.metadata?.fenwright_client === client.slug &&
      s.metadata?.fenwright_invoice === invoice.number;
    if (!ours) continue;
    if (s.payment_status === "paid") value.paid += s.amount_total ?? 0;
    // Finished checkout, money not here yet. After two weeks the debit has failed.
    else if (s.status === "complete" && (s.created ?? 0) * 1000 > Date.now() - 14 * DAY) value.pending = true;
  }
  paymentsCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

/**
 * How much has been paid online for this invoice, for showing on a page. Fails
 * soft: no key, or a slow or unreachable Stripe, shows the invoice as unpaid
 * and never blocks the page.
 */
export async function stripePaidAmount(client: Client, invoice: InvoiceDoc): Promise<number> {
  if (!onlinePaymentAvailable()) return 0;
  try {
    return (await onlinePayments(client, invoice)).paid;
  } catch (err) {
    logStripeFailure("paid lookup", err);
    return 0;
  }
}

/**
 * Open a Stripe page for the balance on an invoice. What Stripe already has
 * for it is checked first, so a second click cannot charge twice; if that
 * cannot be read, no page is opened.
 */
export async function createInvoiceCheckout(input: {
  client: Client;
  docSlug: string;
  invoice: InvoiceDoc;
  returnBase: string;
}): Promise<CheckoutResult> {
  if (!onlinePaymentAvailable()) return { ok: false, error: "Online payment is not set up yet. Please use the bank details instead." };

  const { client, docSlug, invoice, returnBase } = input;
  if (client.onlinePayment === false) {
    return { ok: false, error: "Online payment is not available for this account. Please use the bank details instead." };
  }
  const alreadyPaid = { ok: false, error: "This invoice has already been paid." } as const;
  if (isSettled(invoice)) return alreadyPaid;

  let online: OnlinePayments;
  try {
    online = await onlinePayments(client, invoice);
  } catch (err) {
    logStripeFailure("paid lookup", err);
    return { ok: false, error: PAGE_FAILED };
  }
  if (isSettled(invoice, online.paid)) return alreadyPaid;
  if (online.pending) {
    return {
      ok: false,
      error: "Your bank payment for this invoice is still going through, which can take a few days. Email us if you think something is wrong.",
    };
  }
  const { balanceDue } = invoiceBalance(invoice, online.paid);

  const back = `${returnBase}/portal/${client.slug}/${docSlug}`;
  const form = new URLSearchParams({
    mode: "payment",
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": client.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": String(balanceDue),
    "line_items[0][price_data][product_data][name]": `Invoice ${invoice.number}`,
    "line_items[0][price_data][product_data][description]": `${site.legal.entityName}, ${client.business.name}`,
    success_url: `${back}?payment=success`,
    cancel_url: `${back}?payment=cancelled`,
    client_reference_id: client.slug,
    "metadata[fenwright_client]": client.slug,
    "metadata[fenwright_invoice]": invoice.number,
    "payment_intent_data[metadata][fenwright_client]": client.slug,
    "payment_intent_data[metadata][fenwright_invoice]": invoice.number,
  });
  if (client.business.contact.email) form.set("customer_email", client.business.contact.email);

  try {
    return { ok: true, url: await stripePage("/checkout/sessions", form, CHECKOUT_HOST) };
  } catch (err) {
    logStripeFailure("checkout", err);
    return { ok: false, error: PAGE_FAILED };
  }
}
