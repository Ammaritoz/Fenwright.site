import type { HardeningCheck } from "@/content/clients/types";

/** Words for the firmware checks on the findings page. The pipeline sends the state; the label is ours. */
export const HARDENING_NOTE = "An automatic check read this from the firmware's files; nobody ran the device.";

/** "None found" would read oddly for updates, where clear means something is there. */
export function hardeningLabel(c: Pick<HardeningCheck, "key" | "state">): string {
  if (c.state === "gap") return "Gap";
  if (c.state === "ask") return "To confirm";
  return c.key === "updates" ? "OK" : "None found";
}
