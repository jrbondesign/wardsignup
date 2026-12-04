"use client";

import { useMemo, useState } from "react";
import SlotLabelsEditor from "@/components/create/SlotLabelsEditor";
import { type EditEventCtx } from "@/components/edit/hooks/useEditEvent";
import { LABELS_LOCKED_COPY, applyLabelDraft, labelsTurnOnBlocked, canEditSlotLabels, draftFromSessions, draftToFormState, type LabelDraft } from "@/lib/edit-slot-labels";
import { labelsOnButNoneApply } from "@/lib/spots-session-generator";
import type { CreateFormState } from "@/lib/create-form-state";

/** Same label control as the create form. Applying edits the slot list; Save writes it. */
export default function EditSlotLabels({ ctx, eventType }: { ctx: EditEventCtx; eventType: string }) {
  const { sessions, setSessions, signupsBySession, signupCount } = ctx;
  const [draft, setDraft] = useState<LabelDraft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const current = useMemo(() => draft ?? draftFromSessions(sessions), [draft, sessions]);

  if (eventType !== "spots" || !canEditSlotLabels(sessions)) return null;

  const formState = draftToFormState(current, sessions);
  const set = (patch: Partial<CreateFormState>) => {
    setMessage(null);
    setDraft({
      on: patch.spotsLabelsOn ?? current.on,
      mode: patch.spotsLabelMode ?? current.mode,
      labels: patch.spotsLabels ?? current.labels,
      dayLabels: patch.spotsDayLabels ?? current.dayLabels,
    });
  };

  const apply = () => {
    if (current.on && labelsOnButNoneApply(formState)) {
      setMessage("Add at least one slot label first, or turn labels off.");
      return;
    }
    const result = applyLabelDraft(sessions, current, signupsBySession);
    setSessions(result.sessions);
    const parts: string[] = [];
    if (result.added > 0) parts.push(`${result.added} new ${result.added === 1 ? "slot" : "slots"} added`);
    if (result.removed > 0) parts.push(`${result.removed} empty ${result.removed === 1 ? "slot" : "slots"} removed`);
    if (parts.length === 0) parts.push("Slots updated");
    let text = `${parts.join(", ")}. Save to keep these changes.`;
    if (result.keptWithSignups.length > 0) {
      text += ` ${result.keptWithSignups.length === 1 ? "One slot" : `${result.keptWithSignups.length} slots`} kept because people already signed up (${[...new Set(result.keptWithSignups.map((k) => k.label))].join(", ")}).`;
    }
    setMessage(text);
  };

  const hasLabels = sessions.some((s) => s.label?.trim());
  const locked = labelsTurnOnBlocked(sessions, signupCount);
  if (locked) {
    return (
      <div className="mb-4 space-y-3" data-testid="edit-slot-labels">
        <SlotLabelsEditor state={formState} set={set} lockedNote={LABELS_LOCKED_COPY} />
      </div>
    );
  }
  return (
    <div className="mb-4 space-y-3" data-testid="edit-slot-labels">
      <SlotLabelsEditor state={formState} set={set} capacityNote="New slots copy the time and people per slot of the existing slot." />
      {(current.on || hasLabels) && (
        <div className="space-y-2">
          <p className="text-[12px] text-[#5A8399]">
            People already signed up stay in the first label&apos;s slot. A slot with signups is never removed or relabeled.
          </p>
          <button
            type="button"
            onClick={apply}
            className="px-4 py-2 rounded-xl text-[13px] font-semibold text-white bg-gradient-to-br from-[#0E96B0] to-[#08647E]"
          >
            {current.on ? "Apply labels to slots" : "Remove labels from slots"}
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="text-[12px] text-[#2E5566]">
          {message}
        </p>
      )}
    </div>
  );
}
