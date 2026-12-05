"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { XBB_FILES_MAX } from "@/lib/crm/import/contract";
import { FileSummaryCard, type FileEntry } from "./FileSummaryCard";

export function FileSelectStep({
  entries,
  busy,
  contextError,
  notices,
  loadingContext,
  canContinue,
  onFiles,
  onRemove,
  onClear,
  onContinue,
}: {
  entries: FileEntry[];
  busy: boolean;
  contextError: string | null;
  notices: string[];
  loadingContext: boolean;
  canContinue: boolean;
  onFiles: (files: File[]) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
  onContinue: () => void;
}) {
  const t = useTranslations("dataImport");
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div className="space-y-4">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          onFiles(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-border bg-white px-4 py-8 text-center",
          dragging && "border-oboya-blue bg-oboya-soft-white"
        )}
      >
        <Upload className="size-6 text-oboya-blue" aria-hidden />
        <p className="text-sm font-medium text-oboya-blue-dark">{t("select.dropzone")}</p>
        <p className="max-w-xl text-xs text-muted-foreground">{t("select.hint")}</p>
        <input
          ref={inputRef}
          type="file"
          multiple
          aria-label={t("select.label")}
          data-testid="xbb-file-input"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          onChange={(e) => {
            onFiles(Array.from(e.target.files ?? []).slice(0, XBB_FILES_MAX + 1));
            e.target.value = "";
          }}
        />
        <Button type="button" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
          {t("select.chooseFiles")}
        </Button>
      </div>

      {notices.map((notice) => (
        <p key={notice} role="alert" className="text-sm text-oboya-orange">
          {notice}
        </p>
      ))}
      {busy ? (
        <p role="status" className="text-sm text-muted-foreground">
          {loadingContext ? t("select.loadingContext") : t("select.parsing")}
        </p>
      ) : null}
      {contextError ? (
        <p role="alert" className="text-sm text-oboya-orange">
          {contextError}
        </p>
      ) : null}

      {entries.length > 0 ? (
        <div className="grid gap-3 md:grid-cols-2">
          {entries.map((entry, i) => (
            <FileSummaryCard key={`${entry.name}-${i}`} entry={entry} onRemove={() => onRemove(i)} />
          ))}
        </div>
      ) : null}

      {entries.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={!canContinue || busy}
            onClick={onContinue}
            className="rounded-full bg-oboya-green text-white hover:bg-oboya-green/90"
          >
            {t("select.continue")}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClear}>
            {t("select.clear")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
