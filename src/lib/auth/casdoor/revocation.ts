import type { User } from "@supabase/supabase-js";
import type { CrmSupabaseClient } from "@/lib/supabase/server";

type Amr = Array<{ method?: string; timestamp?: number }>;

/** `amr` claim of an access token already validated by getUser(); [] if unreadable. */
function readAmr(accessToken: string | undefined): Amr {
  try {
    const payload = accessToken?.split(".")[1];
    if (!payload) return [];
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { amr?: Amr };
    return Array.isArray(json.amr) ? json.amr : [];
  } catch {
    return [];
  }
}

/**
 * A Casdoor back-channel logout records the time of the logout against the
 * Casdoor `sub`. A Casdoor-established Supabase session created before that
 * instant is no longer accepted, even though Supabase access tokens are
 * stateless.
 *
 * Only Casdoor-established sessions are subject to the check: a session whose
 * latest authentication method is `password` is independent of Casdoor (and
 * must keep working while Casdoor is down or after any earlier logout). For
 * the others the session's own authentication time (newest first-factor `amr`
 * timestamp, seconds) is compared, falling back to the time of the last Casdoor login.
 */
export async function isCasdoorSessionRevoked(
  supabase: CrmSupabaseClient,
  user: User
): Promise<boolean> {
  let amr: Amr = [];
  try {
    const { data } = await supabase.auth.getSession();
    amr = readAmr(data?.session?.access_token);
  } catch {
    amr = [];
  }
  // Second factors (totp, mfa/*) say nothing about how the session was
  // established, so only the newest first-factor entry counts.
  const latest = amr.reduce<{ method?: string; timestamp: number } | null>(
    (best, entry) =>
      typeof entry?.timestamp === "number" &&
      entry.method !== "totp" &&
      !entry.method?.startsWith("mfa/") &&
      (!best || entry.timestamp > best.timestamp)
        ? { method: entry.method, timestamp: entry.timestamp }
        : best,
    null
  );
  if (latest?.method === "password") return false;

  // The server-written link row is the authority on whether the user is
  // Casdoor-linked; no user-editable metadata is consulted.
  const { data, error } = await supabase
    .from("crm_casdoor_sessions")
    .select("logout_at")
    .eq("user_id", user.id)
    .maybeSingle<{ logout_at: string | null }>();
  if (error) {
    // Fail open (a DB blip must not sign everyone out) but keep it visible.
    console.error("Casdoor revocation lookup failed for user", user.id, error.message);
    return false;
  }
  if (!data?.logout_at) return false;
  const loggedOutAt = Date.parse(data.logout_at);
  if (!Number.isFinite(loggedOutAt)) return false;

  // Fallback (no amr): last Casdoor login time from service-role-only
  // app_metadata. Unknown while a logout is recorded fails toward revoked.
  const fallback = Number(user.app_metadata?.casdoor_auth_at);
  const authAt = latest
    ? latest.timestamp * 1000
    : Number.isFinite(fallback) && fallback > 0
      ? fallback
      : 0;
  return loggedOutAt > authAt;
}
