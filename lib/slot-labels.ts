function norm(s: string | null | undefined): string {
  return (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The member note to show after a name, or null when it only repeats the slot label. */
export function visibleSignupNote(note: string | null | undefined, slotLabel: string | null | undefined): string | null {
  const n = (note ?? "").trim();
  if (!n) return null;
  if (norm(slotLabel) && norm(n) === norm(slotLabel)) return null;
  return n;
}
