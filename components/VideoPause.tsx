"use client";

import { useState } from "react";

/**
 * Pause/play for a looping background video (WCAG 2.2.2 Pause, Stop, Hide).
 * Rendered by Backdrop as a sibling of its picture layer, so it sits in the
 * same section as the video it controls and above the content's z-index.
 * Shown only where the video itself is: tablets and up, motion not reduced.
 */
export function VideoPause({ className }: { className: string }) {
  const [paused, setPaused] = useState(false);
  const label = paused ? "Play background video" : "Pause background video";

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => {
        const video = e.currentTarget.parentElement?.querySelector("video");
        if (!video) return;
        if (paused) void video.play();
        else video.pause();
        setPaused(!paused);
      }}
      className={`absolute right-4 z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/30 bg-ink/50 text-white backdrop-blur-sm transition-colors hover:bg-ink/80 max-md:hidden motion-reduce:hidden sm:right-6 ${className}`}
    >
      <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
        {paused ? <path d="M3 1.5v11l9-5.5z" /> : <path d="M2.5 1.5h3v11h-3zM8.5 1.5h3v11h-3z" />}
      </svg>
    </button>
  );
}
