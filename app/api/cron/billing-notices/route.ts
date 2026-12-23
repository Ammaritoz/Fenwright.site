import { NextResponse, type NextRequest } from "next/server";
import { bearerOk, sendNotices } from "@/lib/portal/billing-jobs";
import { sweepEmails } from "@/lib/portal/outbox";

/**
 * Daily (vercel.json): the written warning 7 days before monitoring pauses, and
 * the notice on the day it pauses (Services Agreement 4.5). Then any portal
 * email that has not gone yet: a backstop for the pipeline. Vercel Cron sends
 * Authorization: Bearer CRON_SECRET.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!bearerOk(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  const result = await sendNotices();
  console.log("[fenwright] billing notices:", JSON.stringify(result));
  const emails = await sweepEmails().catch((err) => ({ error: err instanceof Error ? err.message : "error" }));
  if ("error" in emails || emails.failed) console.error("[fenwright] portal emails not sent:", JSON.stringify(emails));
  return NextResponse.json({ ok: true, result, emails });
}
