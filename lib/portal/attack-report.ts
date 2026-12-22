import { z } from "zod";
import { site } from "@/config/site";

/**
 * "I think we've been attacked": what the client can send, and how it reads.
 *
 * Pure, so the rules are tested directly. Only what happened and a phone number
 * are required: someone in the middle of an attack should not be stopped by a
 * form. The case itself is opened by a person here, once they have phoned the
 * client (`fenwright-watch case open`).
 */

export const ATTACK_KINDS = {
  attack: "Someone attacked our product, or a customer's unit",
  incident: "Our own systems were hit: updates, signing keys, source code or servers",
  unsure: "Not sure yet",
} as const;
export type AttackKind = keyof typeof ATTACK_KINDS;

export const NOT_SURE = "Not sure";
export const MAX_WHAT = 2000;

const FIVE_MINUTES = 5 * 60_000;
const line = (max: number) => z.string().max(max).default("").transform((s) => s.replace(/\s+/g, " ").trim());

export const attackSchema = z.object({
  slug: z.string().min(1).max(120),
  kind: z.enum(Object.keys(ATTACK_KINDS) as [AttackKind, ...AttackKind[]]).catch("unsure"),
  product: line(300),
  what: z
    .string()
    .trim()
    .min(5, "Tell us what happened, even in a few words.")
    .max(MAX_WHAT, `Keep it under ${MAX_WHAT.toLocaleString("en-IE")} characters. We will phone you for the rest.`),
  phone: line(40).refine((p) => p.replace(/\D/g, "").length >= 7, "Give us a phone number we can reach you on now."),
  name: line(120),
  cve: line(60),
  /** Their clock as typed ("2026-12-22T14:30"), and the same moment in UTC from the browser. */
  noticedLocal: z.string().max(40).default(""),
  noticedAt: z.string().max(40).default(""),
});
export type AttackInput = z.infer<typeof attackSchema>;

/** When they noticed. A time in the future is a slip, and the clock must never start from one. */
export function noticedTime(i: Pick<AttackInput, "noticedAt" | "noticedLocal">, now: Date): { text: string; error?: string } {
  if (!i.noticedLocal && !i.noticedAt) return { text: "not given" };
  const t = /Z$/.test(i.noticedAt) ? Date.parse(i.noticedAt) : NaN;
  // Without JavaScript only the local time arrives, and we can't know its timezone.
  if (Number.isNaN(t)) return { text: `${i.noticedLocal || i.noticedAt} (their local time)` };
  if (t > now.getTime() + FIVE_MINUTES) return { text: "", error: "That time is in the future. Check when you first noticed." };
  return { text: utc(new Date(t)) };
}

export function utc(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The topic of the report's message thread, one per report. */
export function attackTopic(now: Date, random: string): string {
  return `attack:${now.toISOString().slice(0, 16).replace(/[-:T]/g, "")}-${random}`;
}
export const isAttackTopic = (topic: string) => /^attack:\d{12}-[a-z0-9]{1,12}$/.test(topic);

export function attackMessage(i: AttackInput, noticed: string, now: Date): string {
  return [
    "Possible attack or security incident",
    "",
    `What it looks like: ${ATTACK_KINDS[i.kind]}`,
    `Product: ${i.product || NOT_SURE}`,
    `First noticed: ${noticed}`,
    `Reported here: ${utc(now)}`,
    ...(i.cve ? [`Vulnerability number: ${i.cve}`] : []),
    `Call back: ${[i.name, i.phone].filter(Boolean).join(", ")}`,
    "",
    i.what,
  ].join("\n");
}

/** The text to whoever is on call. It has what they need to phone back, even if the record could not be saved. */
export function attackSms(business: string, i: AttackInput, noticed: string): string {
  const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 3).trimEnd()}...`);
  return (
    `Fenwright URGENT: ${clip(business, 50)} reports a possible attack. ` +
    `Phone ${i.phone}${i.name ? ` (${clip(i.name, 40)})` : ""} now. ` +
    `Product: ${clip(i.product || "not sure", 50)}. Noticed: ${clip(noticed, 50)}. Details are in their portal messages.`
  );
}

/** Who gets the text: ONCALL_PHONES (comma-separated), else the number that hears about uploads. */
export function onCallPhones(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.ONCALL_PHONES?.trim() || env.INTAKE_NOTIFY_PHONE || "";
  return [...new Set(raw.split(",").map((p) => p.replace(/[\s().-]/g, "")).filter((p) => /^\+[1-9]\d{7,14}$/.test(p)))];
}

/** The number clients phone in an emergency. Shown only inside the portal, never on public pages. */
export function emergencyPhone(env: Record<string, string | undefined> = process.env): string | null {
  const p = env.ONCALL_CLIENT_PHONE?.trim() ?? "";
  return /^\+[\d\s().-]{8,24}$/.test(p) ? p : null;
}

/** How to reach a person when the form is not enough. Reads after "please" or at the start of a sentence. */
export function reachUs(phone: string | null): string {
  return phone ? `phone us on ${phone}` : `phone your contact at Fenwright, or email ${site.brand.email} if you have no number`;
}
