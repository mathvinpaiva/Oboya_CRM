"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { StatusPill, type PillTone } from "@/components/crm/common/StatusPill";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/crm/products/format";
import {
  SYNC_MODES,
  type ProductSyncCardProps,
  type SyncMode,
  type SyncResult,
} from "@/lib/crm/products/api-contract";

const TONES: Record<string, PillTone> = { ok: "success", partial: "warning", skipped: "muted", failed: "danger" };

export function ProductSyncCard({ configured, reason, status, canSync }: ProductSyncCardProps) {
  const t = useTranslations("products.sync");
  const locale = useLocale();
  const router = useRouter();
  const [mode, setMode] = useState<SyncMode>("incremental");
  const [busy, setBusy] = useState(false);
  const when = (iso: string | null | undefined) => (iso ? formatDateTime(iso, locale) : t("never"));
  const [now] = useState(() => Date.now());
  const retryActive = status?.retryAfterUntil ? new Date(status.retryAfterUntil).getTime() > now : false;
  const counts = status?.lastCounts;
  const disabled = !configured || busy || Boolean(status?.running);

  async function run() {
    setBusy(true);
    try {
      const res = await fetch("/api/crm/products/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const body = (await res.json().catch(() => null)) as { run?: SyncResult } | null;
      const run = body?.run;
      if (res.status === 503) toast.error(t("result.notConfigured"));
      else if (res.status === 429) toast.error(t("result.rateLimited"));
      else if (res.status === 409) toast.info(t("result.locked"));
      else if (!run) toast.error(t("result.failed"));
      else if (run.status === "ok") toast.success(t("result.ok"));
      else if (run.status === "partial") toast.info(t("result.partial"));
      else if (run.status === "skipped") {
        toast.info(
          run.reason === "locked"
            ? t("result.locked")
            : run.reason === "retry_after"
              ? t("result.rateLimited")
              : run.reason === "not_configured"
                ? t("result.notConfigured")
                : t("result.skipped"),
        );
      } else toast.error(run.errorCode ? t(`error.${run.errorCode}`) : t("result.failed"));
    } catch {
      toast.error(t("result.failed"));
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base text-oboya-blue-dark">{t("title")}</CardTitle>
        {status?.lastStatus && (
          <StatusPill tone={TONES[status.lastStatus]}>{t(`status.${status.lastStatus}`)}</StatusPill>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!configured && (
          <div role="status" className="rounded-md border border-oboya-orange/40 bg-oboya-soft-white p-3 text-oboya-blue-dark">
            <p className="font-medium">{t("notConfigured")}</p>
            {reason && <p className="mt-1 text-muted-foreground">{t(`reason.${reason}`)}</p>}
          </div>
        )}
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-3">
          <div>
            <dt className="text-xs text-muted-foreground">{t("lastSuccess")}</dt>
            <dd className="text-oboya-blue-dark">{when(status?.lastSuccessAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("lastRun")}</dt>
            <dd className="text-oboya-blue-dark">{when(status?.lastFinishedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">{t("lastFullSweep")}</dt>
            <dd className="text-oboya-blue-dark">{when(status?.lastSweepCompletedAt)}</dd>
          </div>
        </dl>
        {counts && (
          <p className="text-muted-foreground">
            {t("counts", {
              received: counts.received,
              upserted: counts.upserted,
              unchanged: counts.unchanged,
              skipped: counts.skipped,
              deactivated: counts.deactivated,
            })}
          </p>
        )}
        {status?.running && <p className="text-oboya-blue-dark">{t("running")}</p>}
        {status?.sweepInProgress && <p className="text-oboya-blue-dark">{t("sweepInProgress")}</p>}
        {retryActive && status?.retryAfterUntil && (
          <p className="text-oboya-orange">{t("rateLimitedUntil", { time: formatDateTime(status.retryAfterUntil, locale) })}</p>
        )}
        {canSync && status?.lastErrorCode && (
          <p className="text-oboya-orange">{t(`error.${status.lastErrorCode}`)}</p>
        )}
        {canSync && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>{t("mode")}</span>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as SyncMode)}
                disabled={disabled}
                className="h-8 rounded-md border border-border/70 bg-white px-2 text-xs text-oboya-blue-dark"
              >
                {SYNC_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m === "full" ? t("modeFull") : t("modeIncremental")}
                  </option>
                ))}
              </select>
            </label>
            <Button type="button" size="sm" onClick={run} disabled={disabled} aria-disabled={disabled}>
              <RefreshCw className={busy ? "animate-spin" : undefined} aria-hidden />
              {busy ? t("syncing") : t("syncNow")}
            </Button>
            {!configured && <span className="text-xs text-muted-foreground">{t("disabledHint")}</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
