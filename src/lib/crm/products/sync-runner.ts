import type { SyncCounts, SyncErrorCode, SyncMode, SyncResult } from "./api-contract";
import { parseCatalogPage, type CatalogItem, type SkipSample } from "./catalog-schema";

export type BeginResult =
  | { token: string; mode: SyncMode; cursor: string | null; sweepId: string | null }
  | { skipped: "locked" | "retry_after"; retryAfterUntil?: string };
export type ApplyResult = { upserted: number; unchanged: number; skuConflicts: number; deactivated: number; sweepEmpty: boolean };
export type FinishInput = {
  status: SyncResult["status"];
  counts: SyncCounts;
  errorCode?: SyncErrorCode;
  errorStatus?: number;
  retryAfterSeconds?: number;
};
export type SyncStore = {
  begin(i: { mode: SyncMode; trigger: "cron" | "manual"; actorId: string | null }): Promise<BeginResult>;
  applyPage(token: string, page: { items: CatalogItem[]; seenIds: string[]; nextCursor: string | null; samples: SkipSample[] }): Promise<ApplyResult>;
  finish(token: string, input: FinishInput): Promise<void>;
};
export type FetchPageResult =
  | { ok: true; json: unknown }
  | { ok: false; kind: "http"; status: number; retryAfterSeconds?: number }
  | { ok: false; kind: "network" | "invalid_response" };

export type RunInput = {
  mode: SyncMode;
  trigger: "cron" | "manual";
  actorId?: string | null;
  store: SyncStore;
  fetchPage: (cursor: string | null, timeoutMs: number) => Promise<FetchPageResult>;
  now?: () => number;
  budgetMs?: number;
  /** Hosts (URL.host) whose images are kept; others are stored as null. */
  imageHosts?: string[];
};

const MAX_PAGES = 100;
const MIN_PAGE_MS = 10_000;
const FETCH_MS = 15_000;
const zero = (): SyncCounts => ({ pages: 0, received: 0, upserted: 0, unchanged: 0, skipped: 0, skuConflicts: 0, deactivated: 0, done: false });
const isLockLost = (e: unknown) => /lock_lost/.test((e as { message?: string })?.message ?? "");

/** Pages the website catalog into the store. Holds no I/O of its own; never logs. */
export async function runCatalogSync(input: RunInput): Promise<SyncResult> {
  const { store, fetchPage } = input;
  const now = input.now ?? Date.now;
  const budget = input.budgetMs ?? 45_000;
  const start = now();
  const counts = zero();

  const begin = await store.begin({ mode: input.mode, trigger: input.trigger, actorId: input.actorId ?? null });
  if ("skipped" in begin) return { status: "skipped", mode: input.mode, done: false, counts, reason: begin.skipped };
  const { token, mode } = begin;
  let cursor = begin.cursor;

  const end = async (status: SyncResult["status"], extra: Partial<FinishInput> = {}): Promise<SyncResult> => {
    const result: SyncResult = { status, mode, done: counts.done, counts: { ...counts }, ...(extra.errorCode ? { errorCode: extra.errorCode } : {}) };
    if (status === "skipped") result.reason = "retry_after";
    try {
      await store.finish(token, { status, counts, ...extra });
    } catch (e) {
      if (isLockLost(e)) return { ...result, status: "failed", errorCode: "lock_lost" };
      // The run outcome is not recorded; the lease expires on its own.
    }
    return result;
  };

  while (counts.pages < MAX_PAGES) {
    const remaining = budget - (now() - start);
    if (remaining < MIN_PAGE_MS) return end("partial");

    const res = await fetchPage(cursor, Math.min(FETCH_MS, remaining));
    if (!res.ok) {
      if (res.kind !== "http") return end("failed", { errorCode: res.kind });
      if (res.status === 429) {
        const retry = Math.min(3600, Math.max(1, Math.floor(res.retryAfterSeconds ?? 60)));
        return end(counts.pages > 0 ? "partial" : "skipped", { errorCode: "rate_limited", errorStatus: 429, retryAfterSeconds: retry });
      }
      if (res.status === 400 && cursor) return end("failed", { errorCode: "cursor_rejected", errorStatus: 400 });
      if (res.status === 401) return end("failed", { errorCode: "unauthorized", errorStatus: 401 });
      return end("failed", { errorCode: "upstream_error", errorStatus: res.status });
    }

    const page = parseCatalogPage(res.json, input.imageHosts);
    if ("error" in page) return end("failed", { errorCode: "invalid_response" });

    let applied: ApplyResult;
    try {
      applied = await store.applyPage(token, { items: page.items, seenIds: page.seenIds, nextCursor: page.nextCursor, samples: page.samples });
    } catch (e) {
      if (isLockLost(e)) return { status: "failed", mode, done: false, counts: { ...counts }, errorCode: "lock_lost" };
      return end("failed", { errorCode: "db_error" });
    }
    counts.pages++;
    counts.received += page.items.length + page.skipped;
    counts.skipped += page.skipped;
    counts.upserted += applied.upserted;
    counts.unchanged += applied.unchanged;
    counts.skuConflicts += applied.skuConflicts;
    counts.deactivated += applied.deactivated;
    if (applied.sweepEmpty) return end("failed", { errorCode: "sweep_empty" });
    if (page.nextCursor === null) {
      counts.done = true;
      return end("ok");
    }
    cursor = page.nextCursor;
  }
  return end("partial");
}
