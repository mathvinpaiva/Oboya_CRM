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
 * the others the session's own authentication time (latest `amr` timestamp,
 * seconds) is compared, falling back to the time of the last Casdoor login.
 */
export async function isCasdoorSessionRevoked(
  supabase: CrmSupabaseClient,
  user: User
): Promise<boolean> {
  const metadata = user.user_metadata ?? {};
  const sub = typeof metadata.casdoor_sub === "string" ? metadata.casdoor_sub : "";
  if (!sub) return false;

  let amr: Amr = [];
  try {
    const { data } = await supabase.auth.getSession();
    amr = readAmr(data?.session?.access_token);
  } catch {
    amr = [];
  }
  const latest = amr.reduce<{ method?: string; timestamp: number } | null>(
    (best, entry) =>
      typeof entry?.timestamp === "number" && (!best || entry.timestamp > best.timestamp)
        ? { method: entry.method, timestamp: entry.timestamp }
        : best,
    null
  );
  if (latest?.method === "password") return false;

  const authAt = latest ? latest.timestamp * 1000 : Number(metadata.casdoor_auth_at);
  if (!Number.isFinite(authAt) || authAt <= 0) return false;

  const { data, error } = await supabase
    .from("crm_casdoor_sessions")
    .select("logout_at")
    .eq("sub", sub)
    .maybeSingle<{ logout_at: string | null }>();
  if (error || !data?.logout_at) return false;

  const loggedOutAt = Date.parse(data.logout_at);
  return Number.isFinite(loggedOutAt) && loggedOutAt > authAt;
}
