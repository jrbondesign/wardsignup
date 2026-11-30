/** Shown when an emailed sign in link's one time token was already used or timed out. */
export const EXPIRED_LINK_MESSAGE =
  "This sign in link has expired or was already used. Please request a new one.";

/** Supabase reports a spent or stale token_hash as otp_expired ("Token has expired or is invalid"). */
export function isExpiredOrUsedLinkError(error: { code?: string; message?: string }): boolean {
  if (error.code === "otp_expired") return true;
  return /expired|invalid/i.test(error.message ?? "");
}
