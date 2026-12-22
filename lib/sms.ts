import "server-only";

/**
 * SMS over Telnyx, used to text the operator when a firmware upload arrives.
 * Plain fetch rather than the Telnyx SDK: one less dependency.
 */

const API_URL = "https://api.telnyx.com/v2/messages";

/** The upload request is waiting on this, so a hung send is cut off. */
const SEND_TIMEOUT_MS = 8000;

export function smsConfigured(): boolean {
  return Boolean(process.env.TELNYX_API_KEY && process.env.TELNYX_FROM_NUMBER);
}

/**
 * Telnyx reports failures as a JSON `errors` array. Surface the codes and
 * titles only: `detail` can echo the destination number back, and these
 * messages reach logs.
 */
async function describeFailure(res: Response): Promise<string> {
  let detail = "";
  try {
    const body = (await res.json()) as {
      errors?: Array<{ code?: string | number; title?: string }>;
    };
    const parts = (body.errors ?? [])
      .map((e) => [e.code, e.title].filter(Boolean).join(" "))
      .filter(Boolean);
    if (parts.length) detail = `: ${parts.join("; ")}`;
  } catch {
    // Non-JSON body (gateway error page). The status code is the signal.
  }
  return `Telnyx send failed (${res.status})${detail}`;
}

/** Send an SMS. Throws on failure. `to` must be E.164. */
export async function sendSms(to: string, body: string): Promise<void> {
  const key = process.env.TELNYX_API_KEY;
  if (!key) throw new Error("TELNYX_API_KEY is not set");
  const from = process.env.TELNYX_FROM_NUMBER;
  if (!from) throw new Error("TELNYX_FROM_NUMBER is not set");

  const payload: Record<string, string> = { from, to, text: body };
  // Required when `from` is an alphanumeric sender ID rather than a number.
  const profile = process.env.TELNYX_MESSAGING_PROFILE_ID;
  if (profile) payload.messaging_profile_id = profile;

  const res = await fetch(API_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(await describeFailure(res));
}
