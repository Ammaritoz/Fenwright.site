import "server-only";
import { errMeta } from "@/lib/log";

/**
 * Stripe over its HTTP API, shared by one-off invoice payment (checkout.ts) and
 * automatic billing (subscription.ts). Plain fetch with the secret key: no SDK
 * in the site and no key in any client bundle.
 */

/**
 * The Stripe secret key, cleaned. A key pasted into a dashboard often arrives
 * with a trailing newline, a space or surrounding quotes, and Stripe answers any
 * of those with a plain 401.
 */
export function stripeKey(): string | undefined {
  const key = process.env.STRIPE_SECRET_KEY?.trim().replace(/^["']+|["']+$/g, "").trim();
  return key || undefined;
}

/**
 * The non-secret part of a key ("sk_live", "sk_test", "rk_live", "pk_live"), for
 * logs. It tells you at a glance whether a 401 is a wrong kind of key without
 * ever writing the key itself anywhere.
 */
export function stripeKeyKind(key: string | undefined): string {
  return /^([a-z]{2}_(?:live|test))_/.exec(key ?? "")?.[1] ?? "unrecognised";
}

/** A failed call. The message carries the error class only: Stripe's own messages can echo request fields. */
export class StripeError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Log a Stripe failure with what is safe to log about it. */
export function logStripeFailure(what: string, err: unknown): void {
  console.error(`[fenwright] stripe ${what} failed:`, err instanceof StripeError ? err.message : errMeta(err));
}

/** One API call: a GET, or a POST when there is a body. Throws on any failure. */
export async function stripe<T>(path: string, body?: URLSearchParams): Promise<T> {
  const key = stripeKey();
  if (!key) throw new StripeError("STRIPE_SECRET_KEY is not set", 0);
  const method = body ? "POST" : "GET";
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { type?: string; code?: string; param?: string } };
  if (!res.ok) {
    const { type, code, param } = data.error ?? {};
    const detail = [type, code, param].filter(Boolean).join(" ");
    throw new StripeError(`${method} ${path.split("?")[0]} ${res.status} ${detail} (${stripeKeyKind(key)})`, res.status);
  }
  return data;
}

export type StripeSession = {
  id: string;
  created?: number;
  mode?: string;
  status?: string;
  payment_status?: string;
  amount_total?: number;
  currency?: string;
  subscription?: string | null;
  metadata?: Record<string, string>;
};

/**
 * Checkout Sessions, newest first, at most 300. Listing is immediately
 * consistent, unlike Stripe's search, so a client who has just paid sees it
 * straight away.
 */
export async function* checkoutSessions(filter: Record<string, string>): AsyncGenerator<StripeSession> {
  let after: string | undefined;
  for (let page = 0; page < 3; page++) {
    const q = new URLSearchParams({ limit: "100", ...filter, ...(after ? { starting_after: after } : {}) });
    const list = await stripe<{ data?: StripeSession[]; has_more?: boolean }>(`/checkout/sessions?${q}`);
    const sessions = list.data ?? [];
    yield* sessions;
    if (!list.has_more || sessions.length === 0) return;
    after = sessions[sessions.length - 1].id;
  }
}

/** Where to send the client next, or a message to show them. */
export type CheckoutResult = { ok: true; url: string } | { ok: false; error: string };

/** Create a Stripe-hosted page and return its address, refusing anything not on the expected Stripe host. */
export async function stripePage(path: string, body: URLSearchParams, host: string): Promise<string> {
  const { url } = await stripe<{ url?: string }>(path, body);
  if (!url?.startsWith(`https://${host}/`)) throw new StripeError(`POST ${path}: no page address`, 200);
  return url;
}

export const CHECKOUT_HOST = "checkout.stripe.com";
export const BILLING_HOST = "billing.stripe.com";

export const PAGE_FAILED = "We could not open the payment page just now. Please try again, or email us.";
