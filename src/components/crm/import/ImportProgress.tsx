"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { RunProgress } from "@/lib/crm/import/xbb/types";

export function ImportProgress({ progress, onCancel }: { progress: RunProgress; onCancel: () => void }) {
  const t = useTranslations("dataImport.run");
  const pct = progress.rowsTotal > 0 ? Math.round((progress.rowsDone / progress.rowsTotal) * 100) : 0;
  return (
    <div className="space-y-4 rounded-xl border border-border bg-white p-4">
      <p className="text-sm font-medium text-oboya-blue-dark">{t("importing")}</p>
      <div
        role="progressbar"
        aria-label={t("importing")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full bg-oboya-green transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p aria-live="polite" className="text-sm text-muted-foreground">
        {t("progress", {
          done: progress.batchesDone,
          total: progress.batchesTotal,
          rows: progress.rowsDone,
          rowsTotal: progress.rowsTotal,
        })}
        {progress.retrying ? ` · ${t("retrying")}` : ""}
      </p>
      <Button type="button" variant="outline" onClick={onCancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}
