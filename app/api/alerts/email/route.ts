import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getClient } from "@/content/clients";
import { queueClientEmail } from "@/lib/airtable";
import { bearerOk } from "@/lib/portal/billing-jobs";
import { errMeta } from "@/lib/log";

/**
 * Vulnerability alerts to a client's own contacts, sent by fenwright-watch
 * (clientalerts.py). Each becomes one Outbox row, which the Airtable
 * automation emails with a copy to us, like every other client email.
 *
 * Bearer ALERT_EMAIL_TOKEN. The caller names the client and writes the text;
 * the key makes a retry harmless.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const body = z
  .object({
    slug: z.string().min(1).max(120),
    to: z.string().email().max(200),
    subject: z.string().trim().min(1).max(200).refine((s) => !/[\r\n]/.test(s)),
    body: z.string().trim().min(1).max(20_000),
    key: z.string().min(1).max(200),
  })
  .refine((b) => b.key.startsWith(`alert:${b.slug}:`));

export async function POST(req: NextRequest) {
  if (!bearerOk(req.headers.get("authorization"), process.env.ALERT_EMAIL_TOKEN)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { slug, to, subject, body: text, key } = parsed.data;
  if (!getClient(slug)) return NextResponse.json({ error: "unknown client" }, { status: 404 });

  try {
    const queued = await queueClientEmail({ to, subject, body: text, clientSlug: slug, key });
    return NextResponse.json({ ok: true, queued });
  } catch (err) {
    console.error("[fenwright] alert email not queued:", errMeta(err));
    return NextResponse.json({ error: "not queued" }, { status: 502 });
  }
}
