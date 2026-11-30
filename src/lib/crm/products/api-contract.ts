import { z } from "zod";

export const SYNC_MODES = ["incremental", "full"] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

export const SyncRequestSchema = z.object({ mode: z.enum(SYNC_MODES) }).strict();
export type SyncRequest = z.infer<typeof SyncRequestSchema>;

export type SyncRunStatus = "ok" | "partial" | "skipped" | "failed";

export const SYNC_ERROR_CODES = [
  "cursor_rejected",
  "unauthorized",
  "rate_limited",
  "upstream_error",
  "network",
  "invalid_response",
  "lock_lost",
  "db_error",
  "sweep_empty",
] as const;
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number];

export type SyncConfigReason =
  | "missing_url"
  | "invalid_url"
  | "missing_secret"
  | "secret_too_short"
  | "secret_reused";

export type SyncCounts = {
  pages: number;
  received: number;
  upserted: number;
  unchanged: number;
  skipped: number;
  skuConflicts: number;
  deactivated: number;
  done: boolean;
};

export type SyncResult = {
  status: SyncRunStatus;
  mode: SyncMode;
  done: boolean;
  counts: SyncCounts;
  errorCode?: SyncErrorCode;
  /** Set when status is "skipped". */
  reason?: "locked" | "retry_after" | "not_configured";
};

/** Returned by crm_products_sync_status(); never includes cursors, tokens or actor id. */
export type SyncStatus = {
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: SyncRunStatus | null;
  lastMode: SyncMode | null;
  lastCounts: SyncCounts | null;
  lastSweepCompletedAt: string | null;
  sweepInProgress: boolean;
  running: boolean;
  retryAfterUntil: string | null;
  /** Only present for users with products.edit. */
  lastErrorCode?: SyncErrorCode | null;
  lastErrorStatus?: number | null;
};

export type ProductSyncCardProps = {
  configured: boolean;
  reason?: SyncConfigReason;
  status: SyncStatus | null;
  canSync: boolean;
};
export type ProductsComingNextProps = Record<string, never>;
