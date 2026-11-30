import "server-only";

import type { SyncConfigReason } from "./api-contract";

export type CatalogConfig = { origin: string; pathname: string; secret: string };
type Env = Record<string, string | undefined>;

/** Full configuration (includes the secret); only the sync runner may use it. */
export function readCatalogConfig(env: Env = process.env): { ok: true; config: CatalogConfig } | { ok: false; reason: SyncConfigReason } {
  const production = env.NODE_ENV === "production";
  const rawUrl = env.WEBSITE_CATALOG_URL?.trim();
  if (!rawUrl) return { ok: false, reason: "missing_url" };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (
    (url.protocol !== "https:" && !(local && !production)) ||
    url.search || url.hash || url.username || url.password || url.pathname.endsWith("/")
  ) {
    return { ok: false, reason: "invalid_url" };
  }
  const secret = env.CRM_CATALOG_SECRET?.trim();
  if (!secret) return { ok: false, reason: "missing_secret" };
  if (secret.length < 32) return { ok: false, reason: "secret_too_short" };
  if (secret === env.INBOUND_LEADS_SECRET?.trim() || secret === env.CRON_SECRET?.trim()) return { ok: false, reason: "secret_reused" };
  return { ok: true, config: { origin: url.origin, pathname: url.pathname, secret } };
}

/** Safe for pages: only whether sync is configured and why not. */
export function getCatalogEnv(env: Env = process.env): { ok: true } | { ok: false; reason: SyncConfigReason } {
  const r = readCatalogConfig(env);
  return r.ok ? { ok: true } : { ok: false, reason: r.reason };
}
