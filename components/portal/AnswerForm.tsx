"use client";

import { useEffect, useId } from "react";
import { useRouter } from "next/navigation";
import { useFormState } from "react-dom";
import { answerQuestion, type ActionState } from "@/app/portal/[client]/actions";
import { night } from "@/components/portal/night";
import { SubmitButton } from "@/components/portal/SubmitButton";

const initialState: ActionState = {};

/**
 * Answers one of our questions from "Needs you". Closed until asked for, so a
 * list of questions stays short. The server checks the question is this
 * client's, saves the answer, and the refresh then takes it off the list.
 */
export function AnswerForm({ slug, itemId, question, max }: { slug: string; itemId: string; question: string; max: number }) {
  const [state, formAction] = useFormState(answerQuestion, initialState);
  const router = useRouter();
  const id = useId();

  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state.ok, router]);

  return (
    <details className="group/answer">
      <summary className={`${night.btn} cursor-pointer list-none group-open/answer:hidden [&::-webkit-details-marker]:hidden`}>Answer</summary>
      <form action={formAction} className="space-y-2.5" noValidate>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="itemId" value={itemId} />
        <label htmlFor={id} className="sr-only">
          Your answer to: {question}
        </label>
        <textarea
          id={id}
          name="body"
          rows={2}
          maxLength={max}
          placeholder="Your answer"
          className="w-full resize-y rounded-lg border border-night-edge bg-night-raised px-3 py-2.5 text-[0.86rem] text-night-text outline-none placeholder:text-night-faint focus:border-signal-mint focus:ring-2 focus:ring-signal-mint/25"
        />
        <SubmitButton busy="Sending..." className={night.btnPrimary}>
          Send answer
        </SubmitButton>
        {state.error && (
          <p role="alert" className="text-xs leading-relaxed text-signal-orange">
            {state.error}
          </p>
        )}
      </form>
    </details>
  );
}
