"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useFormState } from "react-dom";
import { markItemDone, type ActionState } from "@/app/portal/[client]/actions";
import { night } from "@/components/portal/night";
import { SubmitButton } from "@/components/portal/SubmitButton";

const initialState: ActionState = {};

/**
 * Clears a report draft or an engineer question from "Needs your attention".
 *
 * Receives only the slug and the item id. The server checks that id against the
 * items actually open for this client before it records anything. On success
 * the page refreshes from the server, so the item disappears because it is
 * recorded as done, not because the browser hid it.
 */
export function MarkDoneForm({ slug, itemId }: { slug: string; itemId: string }) {
  const [state, formAction] = useFormState(markItemDone, initialState);
  const router = useRouter();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <form action={formAction} className="shrink-0">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="itemId" value={itemId} />
      <SubmitButton busy="Saving..." className={night.btn}>
        Mark as done
      </SubmitButton>
      {state.error && (
        <p role="alert" className="mt-1.5 max-w-[16rem] text-xs text-signal-orange">
          {state.error}
        </p>
      )}
    </form>
  );
}
