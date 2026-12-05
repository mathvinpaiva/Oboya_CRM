"use client";

import { useTranslations } from "next-intl";
import { FileSpreadsheet, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { ParsedXbbFile } from "@/lib/crm/import/xbb/types";

export type FileEntry = { name: string; parsed?: ParsedXbbFile; error?: string };

export function FileSummaryCard({ entry, onRemove }: { entry: FileEntry; onRemove: () => void }) {
  const t = useTranslations("dataImport");
  const parsed = entry.parsed;
  const error = entry.error ?? (parsed?.error ? t(`errors.${parsed.error}`) : undefined);
  const stats: [string, number][] = parsed
    ? [
        [t("files.rows"), parsed.dataRows],
        [t("files.customers"), parsed.customers.length],
        [t("files.continuationRows"), parsed.continuationRows],
        [t("files.emptyRowsSkipped"), parsed.emptyRowsSkipped],
      ]
    : [];
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-2">
          <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-oboya-blue" aria-hidden />
          <p className="min-w-0 flex-1 break-all text-sm font-medium text-oboya-blue-dark">{entry.name}</p>
          <button
            type="button"
            onClick={onRemove}
            aria-label={t("files.remove", { name: entry.name })}
            className="rounded p-0.5 text-muted-foreground hover:text-oboya-blue-dark"
          >
            <X className="size-4" />
          </button>
        </div>
        {parsed?.format ? (
          <Badge className="bg-oboya-blue/10 text-oboya-blue">
            {t("files.format")}: {parsed.format === "mine" ? t("files.formatMine") : t("files.formatPool")}
          </Badge>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-oboya-orange">
            {error}
          </p>
        ) : null}
        {stats.length > 0 && !parsed?.error ? (
          <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            {stats.map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-base font-semibold text-oboya-blue-dark">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </CardContent>
    </Card>
  );
}
