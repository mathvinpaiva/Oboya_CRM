import "server-only";

import type { SyncMode, SyncResult } from "@/lib/crm/products/api-contract";
import { readCatalogConfig, type CatalogConfig } from "@/lib/crm/products/env.server";
import { buildCatalogSearch, signCatalogRequest } from "@/lib/crm/products/signing";
import { runCatalogSync, type FetchPageResult, type SyncStore } from "@/lib/crm/products/sync-runner";
import { createServiceClient } from "@/lib/supabase/admin";
import { getSupabaseEnv } from "@/lib/supabase/env";

/** Image hosts we keep: the website itself and Supabase storage. */
function imageHosts(cfg: CatalogConfig): string[] {
  const hosts = [new URL(cfg.origin).host];
  try {
    hosts.push(new URL(getSupabaseEnv().url).host);
  } catch {
    // Supabase URL not configured: only the website host is allowed.
  }
  return hosts;
}

const MAX_BODY = 5 * 1024 * 1024;
export const PRODUCTS_SYNC_BUDGET_MS = 45_000;

function makeStore(): SyncStore {
  const db = createServiceClient();
  // Error messages are never surfaced beyond the "lock_lost" marker.
  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.rpc(fn, args);
    if (error) throw new Error(/lock_lost/.test(error.message ?? "") ? "lock_lost" : `db:${error.code ?? "error"}`);
    return data as T;
  };
  return {
    begin: (i) =>
      call("crm_products_sync_begin", { p_mode: i.mode, p_trigger: i.trigger, p_actor: i.actorId }),
    applyPage: (token, p) =>
      call("crm_products_sync_apply_page", {
        p_token: token, p_items: p.items, p_seen_ids: p.seenIds, p_next_cursor: p.nextCursor, p_skip_samples: p.samples,
      }),
    finish: async (token, f) => {
      await call("crm_products_sync_finish", {
        p_token: token, p_status: f.status, p_counts: f.counts, p_error_code: f.errorCode ?? null,
        p_error_status: f.errorStatus ?? null, p_retry_after_seconds: f.retryAfterSeconds ?? null,
      });
    },
  };
}

async function readCapped(res: Response): Promise<unknown> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BODY || !res.body) throw new Error("too_large");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BODY) {
      await reader.cancel();
      throw new Error("too_large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function makeFetchPage(cfg: CatalogConfig) {
  return async (cursor: string | null, timeoutMs: number): Promise<FetchPageResult> => {
    let res: Response;
    try {
      const search = buildCatalogSearch(200, cursor);
      const signature = signCatalogRequest(cfg.secret, cfg.pathname + search, Math.floor(Date.now() / 1000));
      res = await fetch(cfg.origin + cfg.pathname + search, {
        method: "GET",
        headers: { "x-oboya-signature": signature, accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, kind: "network" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const ra = Number(res.headers.get("retry-after"));
      return { ok: false, kind: "http", status: res.status, retryAfterSeconds: Number.isFinite(ra) && ra > 0 ? ra : undefined };
    }
    try {
      return { ok: true, json: await readCapped(res) };
    } catch {
      return { ok: false, kind: "invalid_response" };
    }
  };
}

/**
 * Pulls the website catalog into crm_products (service role). Callers authorise
 * first: the cron route via CRON_SECRET, the manual route via products.edit + rate limit.
 */
export async function runProductsSync(input: {
  mode: SyncMode;
  trigger: "cron" | "manual";
  actorId?: string | null;
}): Promise<SyncResult> {
  const cfg = readCatalogConfig();
  if (!cfg.ok) {
    return {
      status: "skipped", mode: input.mode, done: false, reason: "not_configured",
      counts: { pages: 0, received: 0, upserted: 0, unchanged: 0, skipped: 0, skuConflicts: 0, deactivated: 0, done: false },
    };
  }
  return runCatalogSync({
    ...input,
    store: makeStore(),
    fetchPage: makeFetchPage(cfg.config),
    budgetMs: PRODUCTS_SYNC_BUDGET_MS,
    imageHosts: imageHosts(cfg.config),
  });
}
