"use client";

import { EMAIL_NUDGE_COPY } from "@/lib/email-nudge";

/** One time "Want a reminder before your time?" card shown above Sign Up (test arm only). */
export default function EmailNudgePrompt({
  onAdd,
  onSkip,
  disabled,
}: {
  onAdd: () => void;
  onSkip: () => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="region"
      aria-live="polite"
      aria-label={EMAIL_NUDGE_COPY.title}
      data-testid="email-nudge"
      className="rounded-xl border-[1.5px] border-[rgba(14,150,176,0.30)] bg-[#E6F7FB] px-4 py-3"
    >
      <p className="text-sm font-semibold text-[#0D2B35]">{EMAIL_NUDGE_COPY.title}</p>
      <p className="mt-1 text-[13px] text-[#2E5566] leading-snug">{EMAIL_NUDGE_COPY.body}</p>
      <div className="mt-3 flex items-center gap-4">
        <button
          type="button"
          onClick={onAdd}
          disabled={disabled}
          className="text-sm font-semibold px-4 py-2.5 rounded-xl border-[1.5px] border-[#0E96B0]/30 text-[#2E5566] hover:border-[#0E96B0] hover:bg-white/60 disabled:opacity-60"
        >
          {EMAIL_NUDGE_COPY.addButton}
        </button>
        <button
          type="button"
          onClick={onSkip}
          disabled={disabled}
          className="text-sm text-[#5A8399] bg-transparent border-0 p-0 font-normal hover:underline disabled:opacity-60"
        >
          {EMAIL_NUDGE_COPY.skipButton}
        </button>
      </div>
    </div>
  );
}
