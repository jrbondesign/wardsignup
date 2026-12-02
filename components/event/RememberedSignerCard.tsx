import { maskEmail, signerCardName } from "@/lib/remembered-signer";

/**
 * The visible "Signing up as" card (remember on this device). Names the saved
 * person with a masked email, so a shared phone never fills a form silently.
 * "Not you?" forgets them and "Edit details" shows the filled fields.
 */
export default function RememberedSignerCard({
  name,
  email,
  showReminderLine,
  onNotYou,
  onEdit,
}: {
  name: string;
  email: string;
  showReminderLine: boolean;
  onNotYou: () => void;
  /** Omitted once the fields are showing. */
  onEdit?: () => void;
}) {
  const masked = maskEmail(email);
  return (
    <div
      data-testid="remembered-signer-card"
      // The name and masked email are personal: keep them out of session replay and click capture.
      className="ph-no-capture bg-[#E6F7FB] border border-[#0E96B0]/15 rounded-xl p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold text-[#0D2B35] leading-snug break-words">
            Signing up as {signerCardName(name)}
          </div>
          {masked && <div className="text-xs text-[#2E5566] mt-0.5 break-all">{masked}</div>}
        </div>
        <button
          type="button"
          onClick={onNotYou}
          className="flex-shrink-0 -my-2 -mr-2 px-2 py-2 text-[13px] font-semibold text-[#08647E] hover:text-[#0E96B0] transition-colors"
        >
          Not you?
        </button>
      </div>
      {masked && showReminderLine && (
        <p className="text-[11px] text-[#5A8399] leading-snug mt-1.5">
          A reminder will go to this email <strong className="font-semibold text-[#08647E]">before your time</strong>.
        </p>
      )}
      {onEdit && (
        <button
          type="button"
          onClick={onEdit}
          className="mt-1 -mb-2 -ml-2 px-2 py-2 text-[13px] font-semibold text-[#08647E] hover:text-[#0E96B0] transition-colors"
        >
          Edit details
        </button>
      )}
    </div>
  );
}
