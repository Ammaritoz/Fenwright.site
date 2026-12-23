import "server-only";
import { getClient } from "@/content/clients";
import { site } from "@/config/site";
import {
  createOutboxRow,
  findOutboxRow,
  listOutboxSince,
  listMessagesSince,
  markOutboxRow,
  messageRecordUrl,
  type RecentMessage,
} from "@/lib/airtable";
import { EmailError, isExampleAddress, sendEmail } from "@/lib/email";
import { inTime } from "@/lib/in-time";
import { isAttackTopic } from "@/lib/portal/attack-report";
import { topicLabel } from "@/lib/portal/messages";
import { returnBaseUrl } from "@/lib/portal/checkout";

/**
 * Every email the portal sends, to clients and to us.
 *
 * Each one is a row in the Airtable Outbox: written first, sent, then marked
 * with when it went or why it did not. The row's Key makes it go once. A row
 * left unsent is tried again by sweepEmails(), which the pipeline calls on
 * every pass and the daily cron calls as a backstop.
 */

/** A slow record must not hold up the email itself. */
const RECORD_LIMIT_MS = 4000;
/** An unsent email older than this is no longer news. The pipeline has been warning about it all along. */
const RETRY_DAYS = 3;
/** Leaves room to answer inside the 60 seconds the routes are given. */
const SWEEP_LIMIT_MS = 40_000;

const US = site.brand.email;
const reason = (err: unknown) => (err instanceof EmailError ? err.message : err instanceof Error ? err.name : "error");

export type OutgoingEmail = { to: string; subject: string; body: string; clientSlug: string; key: string };

async function deliver(mail: OutgoingEmail, rowId: string | null): Promise<void> {
  const note = (fields: { SentAt?: string; LastError: string }) =>
    rowId
      ? inTime(markOutboxRow(rowId, fields), RECORD_LIMIT_MS).catch((err) => console.error("[fenwright] outbox not marked:", reason(err)))
      : Promise.resolve();
  const at = () => new Date().toISOString();
  if (isExampleAddress(mail.to)) return note({ SentAt: at(), LastError: "Not sent: a made-up example address" });
  try {
    await sendEmail({
      to: mail.to,
      subject: mail.subject.trim(),
      text: mail.body.trim(),
      key: mail.key,
      replyTo: US,
      ...(mail.to === US ? {} : { bcc: US }),
    });
  } catch (err) {
    await note({ LastError: reason(err) });
    throw err;
  }
  await note({ SentAt: at(), LastError: "" });
}

/**
 * Send one email, once per key. True: it went now. False: it had already gone.
 * Throws when it did not go; the row then waits for the next sweep.
 */
export async function sendPortalEmail(mail: OutgoingEmail): Promise<boolean> {
  let rowId: string | null = null;
  try {
    const row = await inTime(findOutboxRow(mail.key), RECORD_LIMIT_MS);
    if (row?.sent) return false;
    rowId = row?.id ?? (await inTime(createOutboxRow(mail), RECORD_LIMIT_MS));
  } catch (err) {
    // An alert matters more than its record. Resend still drops a repeat of the same key for 24 hours.
    console.error("[fenwright] outbox record failed, sending anyway:", reason(err));
  }
  await deliver(mail, rowId);
  return true;
}

/**
 * The email that goes with one row in Messages: to us when the client writes,
 * to the client when we reply. Neither repeats the message, which can describe
 * an attack or a weakness: it stays in the portal and our records.
 */
export function messageEmail(m: RecentMessage): OutgoingEmail | null {
  const client = getClient(m.clientSlug);
  if (!client) return null;
  const about = !isAttackTopic(m.topic) ? topicLabel(m.topic) : m.author === "Client" ? "a possible attack" : "the attack you reported";
  const key = `message:${m.id}`;
  if (m.author === "Client") {
    const link = messageRecordUrl(m.id);
    return {
      to: US,
      subject: `Portal message: ${client.business.name} on ${about}`,
      body: [
        `${client.business.name} wrote in their portal about ${about}.`,
        ...(m.recheck ? [`They asked for a recheck: ${m.recheck}. Finish it within 2 business days.`] : ["Reply within 1 business day."]),
        ...(link ? [`Read it: ${link}`] : []),
        `To reply, add a row in Messages with Author = Fenwright, ClientSlug = ${m.clientSlug} and Topic = ${m.topic}.${m.recheck ? " Set Outcome to close the recheck." : ""}`,
      ].join("\n\n"),
      clientSlug: m.clientSlug,
      key,
    };
  }
  const { email, name } = client.business.contact;
  if (!email) return null;
  return {
    to: email,
    subject: "We replied in your Fenwright portal",
    body: `Hello ${name.split(" ")[0] || "there"},\n\nWe have replied to your message about ${about}. You can read it in your portal:\n\n${returnBaseUrl(null)}/portal/${client.slug}\n\nFenwright`,
    clientSlug: client.slug,
    key,
  };
}

export type SweepResult = { sent: number; failed: number; reasons: string[] };

/**
 * Send what has not gone: emails that failed, and notices for messages that
 * have none yet. Our replies are typed straight into Airtable, so this is the
 * only thing that tells a client about one. Throws when Airtable cannot be
 * read: "nothing to send" and "could not look" must not read the same.
 */
export async function sweepEmails(now = new Date()): Promise<SweepResult> {
  const started = Date.now();
  const since = new Date(now.getTime() - RETRY_DAYS * 86_400_000);
  // Emails from a little earlier too, so the oldest messages are seen to have theirs.
  const [rows, messages] = await Promise.all([
    listOutboxSince(new Date(since.getTime() - 86_400_000)),
    listMessagesSince(since),
  ]);
  const known = new Set(rows.map((r) => r.key));
  const jobs: { key: string; run: () => Promise<unknown> }[] = rows
    .filter((r) => !r.sent && r.createdAt >= since.toISOString())
    .map((r) => ({ key: r.key, run: () => deliver(r, r.id) }));
  for (const m of messages) {
    const mail = known.has(`message:${m.id}`) ? null : messageEmail(m);
    if (mail) jobs.push({ key: mail.key, run: () => sendPortalEmail(mail) });
  }

  const out: SweepResult = { sent: 0, failed: 0, reasons: [] };
  for (const [i, job] of jobs.entries()) {
    if (Date.now() - started > SWEEP_LIMIT_MS) {
      out.failed += jobs.length - i;
      out.reasons.push("ran out of time");
      break;
    }
    try {
      await job.run();
      out.sent++;
    } catch (err) {
      const why = reason(err);
      if (!out.reasons.includes(why)) out.reasons.push(why);
      if (err instanceof EmailError && err.limited) {
        out.failed += jobs.length - i;
        break;
      }
      out.failed++;
    }
  }
  return out;
}
