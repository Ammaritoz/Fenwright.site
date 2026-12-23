import "server-only";

/**
 * Email over Resend, from our own domain. Plain fetch, like lib/sms.ts.
 *
 * Nothing calls this directly except lib/portal/outbox.ts, which keeps the
 * record and makes each email go once.
 */

const API_URL = "https://api.resend.com/emails";
const SEND_TIMEOUT_MS = 6000;

export class EmailError extends Error {
  constructor(
    message: string,
    /** Resend's limit is reached (100 a day on the free plan), so the next one would fail too. */
    readonly limited = false,
  ) {
    super(message);
    this.name = "EmailError";
  }
}

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

/** Addresses reserved for examples (RFC 2606), as the demo client has. They can only bounce, which hurts our domain. */
export function isExampleAddress(to: string): boolean {
  return /[@.]example\.(com|net|org)$|\.(example|test|invalid|localhost)$/i.test(to.trim());
}

/**
 * Send one plain-text email. Resolves only once Resend has accepted it.
 *
 * `key` is Resend's idempotency key: the same email sent again within 24 hours
 * is accepted but not delivered twice. Errors carry Resend's error name and
 * never its message, which can repeat the address.
 */
export async function sendEmail(mail: {
  to: string;
  subject: string;
  text: string;
  key: string;
  bcc?: string;
  replyTo?: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) throw new EmailError("RESEND_API_KEY or EMAIL_FROM is not set");

  const res = await fetch(API_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": mail.key },
    body: JSON.stringify({
      from,
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
      ...(mail.bcc ? { bcc: [mail.bcc] } : {}),
      ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (res.ok) return;
  const name = await res
    .json()
    .then((b: { name?: unknown }) => (typeof b?.name === "string" && /^[a-z_]{1,60}$/.test(b.name) ? b.name : ""))
    .catch(() => "");
  // This key was already used for an email Resend took, worded slightly differently. It has gone.
  if (res.status === 409 && name === "invalid_idempotent_request") return;
  throw new EmailError(`Resend send failed (${res.status}${name ? ` ${name}` : ""})`, res.status === 429);
}
