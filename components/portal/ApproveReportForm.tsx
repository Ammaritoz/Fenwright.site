"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useFormState } from "react-dom";
import { approveReport, type ActionState } from "@/app/portal/[client]/actions";
import { night } from "@/components/portal/night";
import { SubmitButton } from "@/components/portal/SubmitButton";

const initialState: ActionState = {};

const INPUT =
  "mt-2 w-full rounded-lg border border-night-edge bg-night-raised px-3.5 py-2.5 text-[0.88rem] text-night-text outline-none focus:border-signal-mint focus:ring-2 focus:ring-signal-mint/25";

/**
 * Written approval of the draft on this page. `hash` names the version the
 * reader was shown; the server works it out again from the stored draft and
 * refuses if they differ. Key this by `hash`, so a tick never carries over to a
 * version the reader has not seen.
 */
export function ApproveReportForm({ slug, itemId, hash }: { slug: string; itemId: string; hash: string }) {
  const [state, formAction] = useFormState(approveReport, initialState);
  const router = useRouter();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  if (state.ok) {
    return (
      <p role="status" className="text-[0.86rem] text-signal-mint">
        Your approval is recorded.
      </p>
    );
  }

  return (
    <form action={formAction} autoComplete="off" className="flex flex-col gap-4 print:hidden">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="hash" value={hash} />
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-[0.84rem] text-night-dim">
          Your full name
          <input name="name" type="text" required maxLength={120} autoComplete="name" className={INPUT} />
        </label>
        <label className="text-[0.84rem] text-night-dim">
          Your role
          <input name="role" type="text" required maxLength={120} autoComplete="organization-title" className={INPUT} />
        </label>
      </div>
      <label className="flex items-start gap-3 text-[0.86rem] leading-relaxed text-night-dim">
        <input
          type="checkbox"
          name="approved"
          value="yes"
          required
          className="mt-1 h-4 w-4 shrink-0 rounded border-night-edge bg-night-raised accent-[#6FD6A8]"
        />
        I have read this draft and I approve this version for submission.
      </label>
      <div>
        <SubmitButton busy="Saving..." className={night.btnPrimary}>
          Approve this version
        </SubmitButton>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-signal-orange">
          {state.error}
        </p>
      )}
    </form>
  );
}
