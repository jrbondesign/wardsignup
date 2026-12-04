import type { SupabaseClient } from "@supabase/supabase-js";
import { LABELS_LOCKED_ERROR, canEditSlotLabels, isLabelTurnOnBlocked } from "@/lib/edit-slot-labels";
import { mapDbSessionsToState } from "@/components/edit/edit-page-shared";

export type SlotLabelGuardResult = { ok: true } | { ok: false; status: number; error: string };

export function parseSessionLabels(value: unknown): (string | null)[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((v) => v === null || typeof v === "string") ? (value as (string | null)[]) : null;
}

/**
 * App layer guard: refuses turning slot labels on for a campaign with signups.
 * Only applies where the slot labels control applies (canEditSlotLabels), so
 * class style events keep editing class names. Fails closed on query errors.
 */
export async function checkSlotLabelTurnOn(
  supabase: SupabaseClient,
  campaignId: string,
  nextLabels: (string | null | undefined)[],
): Promise<SlotLabelGuardResult> {
  if (!nextLabels.some((l) => l?.trim())) return { ok: true };

  const { data, error } = await supabase
    .from("sessions")
    .select("id, label, section, session_date, time, end_time, capacity, day_of_week")
    .eq("campaign_id", campaignId);
  if (error || !data) return { ok: false, status: 500, error: "Failed to verify slot labels" };

  const rows = data as { id: string; label: string | null }[];
  if (rows.some((r) => r.label?.trim())) return { ok: true };
  if (!canEditSlotLabels(mapDbSessionsToState(data as unknown[] as never[]))) return { ok: true };

  const { count, error: countErr } = await supabase
    .from("signups")
    .select("id", { count: "exact", head: true })
    .in("session_id", rows.map((r) => r.id));
  if (countErr || count == null) return { ok: false, status: 500, error: "Failed to verify slot labels" };

  if (isLabelTurnOnBlocked(rows.map((r) => r.label), nextLabels, count)) {
    return { ok: false, status: 409, error: LABELS_LOCKED_ERROR };
  }
  return { ok: true };
}
