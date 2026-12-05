"use client";

import { useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ApiError, apiFetch } from "@/components/crm/common/api";
import { CrmPageHeader } from "@/components/crm/layout/CrmPageHeader";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { XBB_FILES_MAX, XBB_FILE_BYTES_MAX, type ImportContextResponse } from "@/lib/crm/import/contract";
import type {
  ImportPlan,
  ParsedXbbFile,
  PlanAction,
  PostBatchResult,
  RunProgress,
  RunReport,
  XbbWarning,
} from "@/lib/crm/import/xbb/types";
import { cn } from "@/lib/utils";
import { FileSelectStep } from "./FileSelectStep";
import type { FileEntry } from "./FileSummaryCard";
import { ImportProgress } from "./ImportProgress";
import { ImportResult } from "./ImportResult";
import { ReviewStep } from "./ReviewStep";

type Stage = "select" | "review" | "import" | "result";
const STAGES: Stage[] = ["select", "review", "import", "result"];
const BATCH_URL = "/api/crm/import/xbb/batch";

// The whole import library (and, through it, the xlsx reader) is loaded only when the admin picks files.
const loadXbb = () => import("@/lib/crm/import/xbb");

async function postBatch(batch: unknown): Promise<PostBatchResult> {
  try {
    const response = await fetch(BATCH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(batch),
    });
    const body = await response.json().catch(() => undefined);
    const retryAfter = Number(response.headers.get("Retry-After"));
    return {
      status: response.status,
      retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      body,
    };
  } catch {
    return { status: 0 };
  }
}

export function XbbImportWizard() {
  const t = useTranslations("dataImport");
  const [stage, setStage] = useState<Stage>("select");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [notices, setNotices] = useState<string[]>([]);
  const [loadingContext, setLoadingContext] = useState(false);
  const [ctx, setCtx] = useState<ImportContextResponse | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [ownerPicks, setOwnerPicks] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, PlanAction>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [progress, setProgress] = useState<RunProgress>({ batchesDone: 0, batchesTotal: 0, rowsDone: 0, rowsTotal: 0 });
  const [report, setReport] = useState<RunReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runId = useRef(0);

  const contextErrorMessage = (e: unknown) =>
    e instanceof ApiError && t.has(`errors.${e.code}`) ? t(`errors.${e.code}`) : t("errors.contextFailed");

  const handleFiles = async (picked: File[]) => {
    setNotices([]);
    if (picked.length === 0) return;
    if (picked.length + entries.length > XBB_FILES_MAX) {
      setNotices([t("select.maxFiles", { max: XBB_FILES_MAX })]);
      return;
    }
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of picked) {
      if (!file.name.toLowerCase().endsWith(".xlsx")) rejected.push(t("select.notXlsx", { name: file.name }));
      else if (file.size > XBB_FILE_BYTES_MAX) {
        rejected.push(t("select.tooLarge", { name: file.name, size: XBB_FILE_BYTES_MAX / 1024 / 1024 }));
      } else accepted.push(file);
    }
    setNotices(rejected);
    if (accepted.length === 0) return;
    setBusy(true);
    const id = ++runId.current;
    const ctxPromise = ctx
      ? Promise.resolve(ctx)
      : apiFetch<ImportContextResponse>("/api/crm/import/xbb/context").catch((e: unknown) => {
          setContextError(contextErrorMessage(e));
          return null;
        });
    const parsedEntries: FileEntry[] = [];
    try {
      const xbb = await loadXbb();
      for (const file of accepted) {
        try {
          const rows = await xbb.readXbbWorkbook(file);
          parsedEntries.push({ name: file.name, parsed: xbb.parseXbbSheet(rows, file.name) });
        } catch (e) {
          const code = e instanceof Error ? e.message : "";
          parsedEntries.push({
            name: file.name,
            error: ["sheetNotFound", "fileTooLarge", "headerNotFound"].includes(code)
              ? t(`errors.${code}`)
              : t("select.parseFailed", { name: file.name }),
          });
        }
      }
    } catch {
      for (const file of accepted) parsedEntries.push({ name: file.name, error: t("select.parseFailed", { name: file.name }) });
    }
    if (!ctx) setLoadingContext(true);
    const loaded = await ctxPromise;
    setLoadingContext(false);
    if (id !== runId.current) return;
    if (loaded) {
      setCtx(loaded);
      setContextError(null);
      setEntityId((current) => current ?? loaded.defaultEntityId);
    }
    setEntries((current) => [...current, ...parsedEntries]);
    setBusy(false);
  };

  const parsedFiles = entries.flatMap((e) => (e.parsed && !e.parsed.error ? [e.parsed] : []));
  const canContinue = Boolean(ctx) && parsedFiles.length > 0;

  const reset = () => {
    runId.current++;
    setStage("select");
    setEntries([]);
    setCtx(null);
    setPlan(null);
    setReport(null);
    setOwnerPicks({});
    setOverrides({});
    setNotices([]);
    setBusy(false);
    setLoadingContext(false);
  };

  const buildPlan = async () => {
    if (!ctx) return;
    const xbb = await loadXbb();
    setPlan(xbb.buildImportPlan(parsedFiles as ParsedXbbFile[], ctx, new Date()));
    setOwnerPicks({});
    setOverrides({});
    setStage("review");
  };

  const ownerMap = useMemo(() => {
    const map: Record<string, string> = {};
    if (!plan || !ctx) return map;
    for (const o of plan.ownerNames) map[o.name] = ownerPicks[o.name] ?? o.autoUserId ?? ctx.me.id;
    return map;
  }, [plan, ctx, ownerPicks]);

  const warnings = useMemo<XbbWarning[]>(
    () => [...parsedFiles.flatMap((f) => f.warnings), ...(plan?.rows.flatMap((r) => r.warnings) ?? [])],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, plan]
  );

  const effective = (key: string, fallback: PlanAction) => overrides[key] ?? fallback;
  const importable = plan ? plan.rows.filter((r) => !r.error && effective(r.clientKey, r.action) !== "skip").length : 0;
  const skipped = plan ? plan.rows.filter((r) => !r.error && effective(r.clientKey, r.action) === "skip").length : 0;

  const start = async () => {
    if (!plan || !ctx) return;
    setConfirmOpen(false);
    const xbb = await loadXbb();
    const batches = xbb.toBatches(plan, ownerMap, overrides, entityId, ctx.me.id);
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ batchesDone: 0, batchesTotal: batches.length, rowsDone: 0, rowsTotal: importable });
    setStage("import");
    const result = await xbb.runImport(batches, { post: postBatch, onProgress: setProgress, signal: controller.signal });
    abortRef.current = null;
    setReport(result);
    setStage("result");
  };

  const download = async () => {
    if (!plan || !report) return;
    const xbb = await loadXbb();
    const blob = new Blob([xbb.reportToCsv(plan, report, overrides)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "xbb-import-report.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <CrmPageHeader title={t("title")} description={t("description")} />
      <ol className="mb-4 flex flex-wrap gap-2 text-xs font-medium" aria-label={t("title")}>
        {STAGES.map((s, i) => (
          <li
            key={s}
            aria-current={s === stage ? "step" : undefined}
            className={cn(
              "rounded-full px-3 py-1",
              s === stage ? "bg-oboya-blue text-white" : "bg-muted text-muted-foreground"
            )}
          >
            {i + 1}. {t(`steps.${s}`)}
          </li>
        ))}
      </ol>

      {stage === "select" ? (
        <FileSelectStep
          entries={entries}
          busy={busy}
          contextError={contextError}
          notices={notices}
          loadingContext={loadingContext}
          canContinue={canContinue}
          onFiles={handleFiles}
          onRemove={(i) => setEntries((current) => current.filter((_, idx) => idx !== i))}
          onClear={reset}
          onContinue={buildPlan}
        />
      ) : null}

      {stage === "review" && plan && ctx ? (
        <ReviewStep
          plan={plan}
          ctx={ctx}
          warnings={warnings}
          entityId={entityId}
          onEntity={setEntityId}
          ownerMap={ownerMap}
          onOwner={(name, id) => setOwnerPicks((current) => ({ ...current, [name]: id }))}
          overrides={overrides}
          onOverride={(key, action) => setOverrides((current) => ({ ...current, [key]: action }))}
          importable={importable}
          onStart={() => setConfirmOpen(true)}
          onBack={() => setStage("select")}
        />
      ) : null}

      {stage === "import" ? <ImportProgress progress={progress} onCancel={() => abortRef.current?.abort()} /> : null}

      {stage === "result" && plan && report ? (
        <ImportResult plan={plan} report={report} skipped={skipped} onDownload={download} onStartOver={reset} />
      ) : null}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("run.confirmTitle")}</DialogTitle>
            <DialogDescription>{t("run.confirmBody", { rows: importable })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>
              {t("run.cancel")}
            </Button>
            <Button type="button" onClick={start} className="bg-oboya-green text-white hover:bg-oboya-green/90">
              {t("run.start")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
