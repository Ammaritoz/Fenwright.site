"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormState } from "react-dom";
import { reportAttack, type AttackState } from "@/app/portal/[client]/actions";
import { night } from "@/components/portal/night";
import { SubmitButton } from "@/components/portal/SubmitButton";

const initial: AttackState = {};
const field =
  "mt-2 w-full rounded-lg border border-night-edge bg-night-raised px-3.5 py-2.5 text-[0.9rem] text-night-text outline-none placeholder:text-night-faint focus:border-signal-mint focus:ring-2 focus:ring-signal-mint/25";

/**
 * Report a possible attack. Receives product names the client already sees in
 * the sidebar. On success it says exactly what did and did not get through.
 */
export function ReportAttackForm({
  slug,
  products,
  kinds,
  name,
  notSure,
  max,
  reach,
}: {
  slug: string;
  products: string[];
  kinds: [string, string][];
  name: string;
  notSure: string;
  max: number;
  /** "phone us on +353 ..." */
  reach: string;
}) {
  const [state, action] = useFormState(reportAttack, initial);
  const [local, setLocal] = useState("");
  const router = useRouter();
  const done = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!state.ok) return;
    done.current?.focus();
    router.refresh();
  }, [state, router]);

  if (state.ok) {
    const both = state.texted && state.saved;
    return (
      <section
        ref={done}
        tabIndex={-1}
        role="status"
        className={`rounded-xl border px-5 py-5 outline-none sm:px-6 ${
          state.texted ? "border-signal-mint/40 bg-signal-mint/[0.06]" : "border-signal-amber/40 bg-signal-amber/[0.07]"
        }`}
      >
        <h2 className={`font-ui text-[0.95rem] font-medium ${state.texted ? "text-signal-mint" : "text-signal-amber"}`}>
          {state.texted ? "We have your report" : "Saved, but phone us now"}
        </h2>
        <p className="mt-2 text-[0.88rem] leading-relaxed text-night-text">
          {both && `We received it at ${state.at} and texted the person on call. They will phone you on ${state.phone}.`}
          {state.texted && !state.saved && `We texted the person on call at ${state.at}, and they will phone you on ${state.phone}. We could not save the details, so keep what you wrote and have it ready.`}
          {!state.texted && `We received it at ${state.at}, but the text to the person on call did not go through. Please ${reach}.`}
        </p>
        {state.texted && (
          <p className="mt-2 text-[0.84rem] leading-relaxed text-night-dim">
            Heard nothing and it can&apos;t wait? Please {reach}.
          </p>
        )}
      </section>
    );
  }

  // datetime-local has no timezone. The browser knows it, so the exact moment travels alongside.
  const parsed = local ? new Date(local) : null;
  const iso = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : "";

  return (
    <form action={action} className={`${night.panel} space-y-6 px-5 py-5 sm:px-6`} noValidate>
      <div>
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="noticedAt" value={iso} />
        <label htmlFor="what" className="block text-[0.88rem] text-night-text">
          What happened?
        </label>
        <textarea
          id="what"
          name="what"
          rows={4}
          maxLength={max}
          required
          className={`${field} resize-y`}
          placeholder="e.g. A customer's gateway was logged into from outside and its settings were changed."
        />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="phone" className="block text-[0.88rem] text-night-text">
            Phone number we can reach you on now
          </label>
          <input id="phone" name="phone" type="tel" autoComplete="tel" required maxLength={40} className={field} placeholder="+353 86 123 4567" />
        </div>
        <div>
          <label htmlFor="name" className="block text-[0.88rem] text-night-text">
            Who should we ask for?
          </label>
          <input id="name" name="name" autoComplete="name" maxLength={120} defaultValue={name} className={field} />
        </div>
      </div>

      <fieldset>
        <legend className="text-[0.88rem] text-night-text">What does it look like?</legend>
        <div className="mt-2.5 space-y-2">
          {kinds.map(([value, label]) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-3 rounded-lg border border-night-line px-3.5 py-3 text-[0.86rem] text-night-dim transition-colors hover:border-night-edge has-[:checked]:border-signal-mint/60 has-[:checked]:bg-signal-mint/[0.07] has-[:checked]:text-night-text"
            >
              <input type="radio" name="kind" value={value} defaultChecked={value === "unsure"} className="h-4 w-4 shrink-0 accent-[#6FD6A8]" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="product" className="block text-[0.88rem] text-night-text">
            Which product? <span className="text-night-mute">(if you know)</span>
          </label>
          <select id="product" name="product" defaultValue={products.length === 1 ? products[0] : notSure} className={field}>
            {products.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            <option value={notSure}>{notSure}</option>
          </select>
        </div>
        <div>
          <label htmlFor="noticed" className="block text-[0.88rem] text-night-text">
            When did you first notice? <span className="text-night-mute">(your local time)</span>
          </label>
          <input
            id="noticed"
            name="noticedLocal"
            type="datetime-local"
            value={local}
            onChange={(e) => setLocal(e.target.value)}
            aria-describedby="noticed-hint"
            className={`${field} [color-scheme:dark]`}
          />
          <p id="noticed-hint" className="mt-1.5 text-[0.78rem] text-night-mute">
            Reporting deadlines can run from this moment.
          </p>
        </div>
      </div>

      <div>
        <label htmlFor="cve" className="block text-[0.88rem] text-night-text">
          Vulnerability number <span className="text-night-mute">(if you have one)</span>
        </label>
        <input id="cve" name="cve" maxLength={60} className={`${field} sm:max-w-xs`} placeholder="CVE-2026-12345" autoCapitalize="characters" />
      </div>

      {state.error && (
        <p role="alert" className="text-sm leading-relaxed text-signal-orange">
          {state.error}
        </p>
      )}
      <SubmitButton busy="Sending..." className={night.btnPrimary}>
        Alert Fenwright now
      </SubmitButton>
    </form>
  );
}
