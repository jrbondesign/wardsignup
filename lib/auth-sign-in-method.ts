/**
 * Properties for the `user_signed_in` PostHog event, read from the
 * /auth/callback URL as it first loads (before the sign in secrets are
 * stripped from the address bar).
 *
 * - `?code=` is Google: signInWithOAuth uses the PKCE flow, so Google returns
 *   a code. No emailed link in this app carries a code.
 * - `?token_hash=` is an emailed link we send ourselves (sign in or co admin
 *   invite). Invite links carry `next=/orgs/accept?...`.
 * - `#access_token=` is a link verified by Supabase itself (its own emails),
 *   which also means an emailed link.
 *
 * Until Nov 30, 2026 the callback sent these swapped: Google sign ins were
 * labelled "magic_link" and every emailed link "google".
 */
export type SignInMethod = "google" | "magic_link";
export type SignInLinkType = "sign_in" | "invite";

export interface SignInEventProps {
  method: SignInMethod;
  link_type?: SignInLinkType;
}

export function signInEventProps(params: {
  code: string | null;
  tokenHash: string | null;
  hasHashTokens: boolean;
  next: string | null;
}): SignInEventProps | null {
  if (params.code) return { method: "google" };
  if (params.tokenHash || params.hasHashTokens) {
    return {
      method: "magic_link",
      link_type: params.next?.startsWith("/orgs/accept") ? "invite" : "sign_in",
    };
  }
  return null;
}
