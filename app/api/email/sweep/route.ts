import { NextResponse, type NextRequest } from "next/server";
import { bearerOk } from "@/lib/portal/billing-jobs";
import { sweepEmails } from "@/lib/portal/outbox";

/**
 * Send any portal email that has not gone yet (lib/portal/outbox.ts).
 * fenwright-watch calls this on every pass with Bearer ALERT_EMAIL_TOKEN, and
 * warns us when `failed` is not 0.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  if (!bearerOk(req.headers.get("authorization"), process.env.ALERT_EMAIL_TOKEN)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }
  try {
    return NextResponse.json(await sweepEmails());
  } catch (err) {
    console.error("[fenwright] email sweep failed:", err instanceof Error ? err.message : "error");
    return NextResponse.json({ error: "could not read the outbox" }, { status: 502 });
  }
}
