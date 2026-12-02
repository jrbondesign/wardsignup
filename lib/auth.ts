import { createClient, SupabaseClient, User } from "@supabase/supabase-js";
import { createBrowserClient } from "@supabase/ssr";
import { AUTH_RETURN_STORAGE_KEY, safeReturnPath } from "./auth-return-path";
import { posthogDistinctIdHeader, resetPostHogOnSignOut } from "./posthog-client";
import type { AuthError } from "@supabase/supabase-js";
import { Database } from "./types";
import { createServiceRoleClient } from "./supabase-admin";
import { CLAUDE_MCP_ENABLED } from "./claude-mcp";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

/**
 * Browser client: @supabase/ssr stores the session in cookies (PKCE + refresh in middleware).
 * Do not call from server render paths that trigger auth writes — use useEffect/handlers only.
 */
export const createClientComponentClient = (): SupabaseClient<Database> => {
  if (typeof window === "undefined") {
    return createClient<Database>(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }

  return createBrowserClient(
    supabaseUrl,
    supabaseAnonKey,
  ) as SupabaseClient<Database>;
};

/** Anonymous Supabase client for server code that must not use the user’s cookies (e.g. some RPCs). */
export const createAnonSupabaseClient = () => {
  return createClient<Database>(supabaseUrl, supabaseAnonKey);
};

/** Supabase client that acts as the bearer of the given access token (RLS uses JWT claims). */
export function createSupabaseWithAccessToken(accessToken: string) {
  return createClient<Database>(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

export async function getAuthFromRequest(request: Request): Promise<
  | { ok: true; supabase: SupabaseClient<Database>; user: User }
  | { ok: false; message: string; status: number }
> {
  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace(/^Bearer\s+/i, "")?.trim();
  if (!token) {
    return { ok: false, message: "Authorization token required", status: 401 };
  }

  // MCP API key path: tokens prefixed with "wsu_live_" or "wsu_test_"
  if (token.startsWith("wsu_live_") || token.startsWith("wsu_test_")) {
    if (!CLAUDE_MCP_ENABLED) {
      return { ok: false, message: "This feature is not available.", status: 401 };
    }
    return getAuthFromMcpApiKey(token);
  }

  // Standard Supabase JWT path
  const supabase = createSupabaseWithAccessToken(token);
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) {
    return { ok: false, message: "User authentication required", status: 401 };
  }
  return { ok: true, supabase, user };
}

async function getAuthFromMcpApiKey(apiKey: string): Promise<
  | { ok: true; supabase: SupabaseClient<Database>; user: User }
  | { ok: false; message: string; status: number }
> {
  try {
    const { createHash } = await import("crypto");
    const tokenHash = createHash("sha256").update(apiKey).digest("hex");

    const admin = createServiceRoleClient();

    const { data: mcpToken, error: tokenError } = await admin
      .from("mcp_tokens" as never)
      .select("user_id")
      .eq("token_hash", tokenHash)
      .single() as { data: { user_id: string } | null; error: unknown };

    if (tokenError || !mcpToken) {
      return { ok: false, message: "Invalid API key", status: 401 };
    }

    const { data: { user }, error: userError } = await admin.auth.admin.getUserById(mcpToken.user_id);
    if (userError || !user?.email) {
      return { ok: false, message: "User not found", status: 401 };
    }

    // Impersonate the token owner with a user JWT so PostgREST applies RLS.
    // Service role is only used for the hash lookup and last_used_at bump.
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "magiclink",
      email: user.email,
    });
    const hashedToken = linkData?.properties?.hashed_token;
    if (linkError || !hashedToken) {
      console.error("[getAuthFromMcpApiKey] generateLink", linkError);
      return { ok: false, message: "Authentication error", status: 500 };
    }

    const anon = createAnonSupabaseClient();
    const { data: otpData, error: otpError } = await anon.auth.verifyOtp({
      token_hash: hashedToken,
      type: "email",
    });
    const accessToken = otpData.session?.access_token;
    if (otpError || !accessToken) {
      console.error("[getAuthFromMcpApiKey] verifyOtp", otpError);
      return { ok: false, message: "Authentication error", status: 500 };
    }

    // Update last_used_at (fire-and-forget)
    void admin
      .from("mcp_tokens" as never)
      .update({ last_used_at: new Date().toISOString() } as never)
      .eq("token_hash", tokenHash);

    return { ok: true, supabase: createSupabaseWithAccessToken(accessToken), user };
  } catch (err) {
    console.error("[getAuthFromMcpApiKey]", err);
    return { ok: false, message: "Authentication error", status: 500 };
  }
}

export async function getCurrentUser() {
  const supabase = createClientComponentClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return null;
  }

  return user;
}

/**
 * OAuth return URL from the allowlisted host only. Do not fall back to
 * window.location.origin: a preview or unknown host would otherwise become
 * the Google callback. Supabase matches the full redirectTo string against
 * Redirect URLs, so this must stay a bare /auth/callback with no query.
 */
export async function trustedOAuthRedirectTo(): Promise<string | null> {
  try {
    const res = await fetch("/api/auth/oauth-redirect-to", {
      credentials: "same-origin",
    });
    const json = (await res.json().catch(() => ({}))) as { redirectTo?: string };
    if (
      res.ok &&
      typeof json.redirectTo === "string" &&
      /^https?:\/\//.test(json.redirectTo) &&
      json.redirectTo.includes("/auth/callback")
    ) {
      return json.redirectTo;
    }
  } catch {
    // Untrusted or unreachable.
  }
  return null;
}

export async function signInWithMagicLink(email: string, opts: { captchaToken?: string | null } = {}) {
  if (typeof window === "undefined") {
    return { data: null, error: { message: "Magic link is only available in the browser." } as AuthError };
  }

  let next: string | undefined;
  try {
    const n = safeReturnPath(sessionStorage.getItem(AUTH_RETURN_STORAGE_KEY));
    if (n) next = n;
  } catch {
    // sessionStorage may be unavailable
  }

  const res = await fetch("/api/auth/send-magic-link", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...posthogDistinctIdHeader(),
    },
    body: JSON.stringify({
      email: email.trim(),
      next,
      ...(opts.captchaToken ? { captchaToken: opts.captchaToken } : {}),
    }),
  });

  const json = (await res.json().catch(() => ({}))) as {
    error?: string;
    ok?: boolean;
    alreadySent?: boolean;
  };

  if (!res.ok) {
    const message = json.error ?? res.statusText ?? "Please try again.";
    console.error("send-magic-link:", res.status, message);
    return { data: null, error: { message } as AuthError };
  }

  return { data: json, error: null };
}

export async function signInWithGoogle() {
  const supabase = createClientComponentClient();

  const redirectTo = await trustedOAuthRedirectTo();
  if (!redirectTo) {
    const message =
      "This page is not a trusted Ward Signup host. Open wardsignup.com and try again.";
    console.error("Google OAuth error: untrusted host");
    return { data: null, error: { message } as AuthError };
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo,
      // Force account chooser so users can switch Gmail accounts.
      queryParams: {
        prompt: "select_account",
      },
    },
  });

  if (error) {
    console.error("Google OAuth error:", error);
  }

  return { data, error };
}

export async function signOut() {
  const supabase = createClientComponentClient();
  const { error } = await supabase.auth.signOut();
  // Only unlink PostHog once the session is really gone. On error Supabase
  // keeps the session, so the person is still signed in.
  if (!error) resetPostHogOnSignOut();
  return { error };
}
