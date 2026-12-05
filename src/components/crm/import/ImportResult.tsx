"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ImportPlan, RunReport } from "@/lib/crm/import/xbb/types";

export function summarizeReport(plan: ImportPlan, report: RunReport, skipped: number) {
  const r = report.results;
  const count = (s: string) => r.filter((x) => x.status === s).length;
  const failed = new Set([
    ...r.filter((x) => x.status === "error").map((x) => x.clientKey),
    ...Object.keys(report.batchErrors),
  ]);
  return {
    created: count("created"),
    updated: count("updated"),
    unchanged: count("unchanged"),
    skipped,
    // Plan-error rows are never sent, so they cannot also appear in `failed`; the sum has no double count.
    errors: failed.size + plan.counts.errors,
    contactsCreated: r.reduce((n, x) => n + x.contactsCreated, 0),
  };
}

export function ImportResult({
  plan,
  report,
  skipped,
  onDownload,
  onStartOver,
}: {
  plan: ImportPlan;
  report: RunReport;
  skipped: number;
  onDownload: () => void;
  onStartOver: () => void;
}) {
  const t = useTranslations("dataImport");
  const s = summarizeReport(plan, report, skipped);
  const items: [string, number][] = [
    [t("result.created"), s.created],
    [t("result.updated"), s.updated],
    [t("result.unchanged"), s.unchanged],
    [t("result.skipped"), s.skipped],
    [t("result.errors"), s.errors],
    [t("result.contactsCreated"), s.contactsCreated],
  ];
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-oboya-blue-dark">
        {report.cancelled ? t("result.cancelledTitle") : t("result.title")}
      </h2>
      {report.authFailed ? (
        <p className="text-sm text-muted-foreground">{t("errors.authFailed")}</p>
      ) : report.cancelled ? (
        <p className="text-sm text-muted-foreground">{t("errors.cancelled")}</p>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="xbb-result">
        {items.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-white p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-xl font-semibold text-oboya-blue-dark">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={onDownload} className="gap-1.5">
          <Download className="size-4" aria-hidden />
          {t("result.downloadCsv")}
        </Button>
        <Link
          href="/accounts"
          className="inline-flex h-8 items-center rounded-lg border border-border bg-white px-2.5 text-sm font-medium text-oboya-blue-dark hover:bg-muted"
        >
          {t("result.viewAccounts")}
        </Link>
        <Button type="button" variant="ghost" onClick={onStartOver}>
          {t("result.startOver")}
        </Button>
      </div>
    </div>
  );
}
