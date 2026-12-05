"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { FilterTabs } from "@/components/crm/common/FilterBar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ImportContextResponse } from "@/lib/crm/import/contract";
import type { ImportPlan, PlanAction, PlanRow, XbbWarning } from "@/lib/crm/import/xbb/types";

const PAGE_SIZE = 50;
const selectClass =
  "h-9 w-full rounded-lg border border-input bg-white px-2.5 text-sm text-oboya-blue-dark disabled:opacity-60";

type Filter = "all" | "new" | "merge" | "merged" | "errors";

export function ImportCounts({ plan, warnings }: { plan: ImportPlan; warnings: number }) {
  const t = useTranslations("dataImport.counts");
  const items: [string, number][] = [
    [t("customers"), plan.counts.customers],
    [t("new"), plan.counts.new],
    [t("merge"), plan.counts.merge],
    [t("inFileMerged"), plan.counts.inFileMerged],
    [t("contacts"), plan.counts.contacts],
    [t("errors"), plan.counts.errors],
    [t("warnings"), warnings],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" data-testid="xbb-counts">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-lg border border-border bg-white p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-xl font-semibold text-oboya-blue-dark">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function OwnerMappingPanel({
  plan,
  ctx,
  ownerMap,
  onChange,
}: {
  plan: ImportPlan;
  ctx: ImportContextResponse;
  ownerMap: Record<string, string>;
  onChange: (name: string, userId: string) => void;
}) {
  const t = useTranslations("dataImport.owners");
  if (plan.ownerNames.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-border bg-white p-4">
      <h3 className="text-sm font-semibold text-oboya-blue-dark">{t("title")}</h3>
      <p className="text-xs text-muted-foreground">{t("description")}</p>
      <ul className="divide-y divide-border">
        {plan.ownerNames.map((owner) => (
          <li key={owner.name} className="grid gap-2 py-2 sm:grid-cols-[1fr_auto_minmax(0,16rem)] sm:items-center">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium text-oboya-blue-dark">{owner.name || t("blankName")}</p>
              <p className="text-xs text-muted-foreground">
                {t("customers")}: {owner.count}
              </p>
            </div>
            <Badge
              className={owner.autoUserId ? "bg-oboya-green/10 text-oboya-green" : "bg-oboya-orange/10 text-oboya-orange"}
            >
              {owner.autoUserId ? t("autoMatched") : t("unmatched")}
            </Badge>
            <select
              aria-label={`${t("crmUser")}: ${owner.name || t("blankName")}`}
              className={selectClass}
              value={ownerMap[owner.name] ?? ctx.me.id}
              onChange={(e) => onChange(owner.name, e.target.value)}
            >
              {ctx.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.id === ctx.me.id ? t("defaultMe", { name: u.fullName }) : u.fullName}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function WarningsList({ warnings, truncated }: { warnings: XbbWarning[]; truncated: boolean }) {
  const t = useTranslations("dataImport.warnings");
  const grouped = useMemo(() => {
    const map = new Map<string, number>();
    for (const w of warnings) if (w.code !== "existingTruncated") map.set(w.code, (map.get(w.code) ?? 0) + 1);
    if (truncated) map.set("existingTruncated", 1);
    return [...map.entries()];
  }, [warnings, truncated]);
  if (grouped.length === 0) return null;
  return (
    <details className="group rounded-xl border border-border bg-white p-4">
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-oboya-blue-dark">
        <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
        {t("title")} ({grouped.reduce((n, [, c]) => n + c, 0)})
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {grouped.map(([code, count]) => (
          <li key={code}>{t.has(code) ? t(code, { count }) : code}</li>
        ))}
      </ul>
    </details>
  );
}

function useRowText() {
  const t = useTranslations("dataImport");
  return {
    error: (row: PlanRow) => (row.error ? (t.has(`errors.${row.error}`) ? t(`errors.${row.error}`) : row.error) : ""),
    match: (row: PlanRow) => (row.match ? t(`preview.matchBy.${row.match.by}`) : t("preview.noMatch")),
  };
}

export function ImportPreviewTable({
  plan,
  overrides,
  onOverride,
}: {
  plan: ImportPlan;
  overrides: Record<string, PlanAction>;
  onOverride: (clientKey: string, action: PlanAction) => void;
}) {
  const t = useTranslations("dataImport.preview");
  const text = useRowText();
  const [filter, setFilter] = useState<Filter>("all");
  const [page, setPage] = useState(1);

  const filters: Record<Filter, (r: PlanRow) => boolean> = {
    all: () => true,
    new: (r) => !r.error && !r.match,
    merge: (r) => !r.error && !!r.match,
    merged: (r) => r.display.memberCount > 1,
    errors: (r) => !!r.error,
  };
  const rows = useMemo(() => plan.rows.filter(filters[filter]), [plan.rows, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const visible = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const actionSelect = (row: PlanRow) => (
    <select
      aria-label={`${t("colAction")}: ${row.display.name}`}
      className={selectClass}
      disabled={!!row.error}
      value={overrides[row.clientKey] ?? row.action}
      onChange={(e) => onOverride(row.clientKey, e.target.value as PlanAction)}
    >
      <option value="create">{t("action.create")}</option>
      {row.match ? <option value="merge">{t("action.merge")}</option> : null}
      <option value="skip">{t("action.skip")}</option>
    </select>
  );

  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold text-oboya-blue-dark">{t("title")}</h3>
      <FilterTabs
        value={filter}
        onChange={(v) => {
          setFilter(v as Filter);
          setPage(1);
        }}
        options={[
          { value: "all", label: t("filterAll"), count: plan.rows.length },
          { value: "new", label: t("filterNew"), count: plan.rows.filter(filters.new).length },
          { value: "merge", label: t("filterMerge"), count: plan.rows.filter(filters.merge).length },
          { value: "merged", label: t("filterMerged"), count: plan.rows.filter(filters.merged).length },
          { value: "errors", label: t("filterErrors"), count: plan.rows.filter(filters.errors).length },
        ]}
      />
      {visible.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : null}

      <div className="hidden md:block" data-testid="xbb-preview-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("colName")}</TableHead>
              <TableHead>{t("colCountry")}</TableHead>
              <TableHead>{t("colOwner")}</TableHead>
              <TableHead>{t("colMatch")}</TableHead>
              <TableHead className="w-44">{t("colAction")}</TableHead>
              <TableHead>{t("colContacts")}</TableHead>
              <TableHead>{t("colFill")}</TableHead>
              <TableHead>{t("colSources")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row) => (
              <TableRow key={row.clientKey}>
                <TableCell className="max-w-56 whitespace-normal break-words font-medium">
                  {row.display.name}
                  {row.display.alsoKnownAs.length > 0 ? (
                    <p className="text-xs font-normal text-muted-foreground">
                      {t("alsoKnownAs", { names: row.display.alsoKnownAs.join(", ") })}
                    </p>
                  ) : null}
                  {row.error ? <p className="text-xs text-oboya-orange">{text.error(row)}</p> : null}
                </TableCell>
                <TableCell>{row.display.country ?? ""}</TableCell>
                <TableCell className="whitespace-normal break-words">{row.display.ownerName}</TableCell>
                <TableCell>
                  <Badge variant="outline">{text.match(row)}</Badge>
                </TableCell>
                <TableCell>{actionSelect(row)}</TableCell>
                <TableCell>{row.contactsCount}</TableCell>
                <TableCell className="max-w-48 whitespace-normal break-words">{row.filledFieldsPreview.join(", ")}</TableCell>
                <TableCell className="max-w-48 whitespace-normal break-words text-xs text-muted-foreground">
                  {row.display.sources.join(", ")}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ul className="space-y-2 md:hidden" data-testid="xbb-preview-cards">
        {visible.map((row) => (
          <li key={row.clientKey} className="space-y-2 rounded-lg border border-border bg-white p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 break-words text-sm font-medium text-oboya-blue-dark">{row.display.name}</p>
              <Badge variant="outline">{text.match(row)}</Badge>
            </div>
            {row.display.alsoKnownAs.length > 0 ? (
              <p className="break-words text-xs text-muted-foreground">
                {t("alsoKnownAs", { names: row.display.alsoKnownAs.join(", ") })}
              </p>
            ) : null}
            {row.error ? <p className="text-xs text-oboya-orange">{text.error(row)}</p> : null}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">{t("colCountry")}</dt>
              <dd className="break-words">{row.display.country ?? ""}</dd>
              <dt className="text-muted-foreground">{t("colOwner")}</dt>
              <dd className="break-words">{row.display.ownerName}</dd>
              <dt className="text-muted-foreground">{t("colContacts")}</dt>
              <dd>{row.contactsCount}</dd>
              <dt className="text-muted-foreground">{t("colFill")}</dt>
              <dd className="break-words">{row.filledFieldsPreview.join(", ")}</dd>
              <dt className="text-muted-foreground">{t("colSources")}</dt>
              <dd className="break-words">{row.display.sources.join(", ")}</dd>
            </dl>
            {actionSelect(row)}
          </li>
        ))}
      </ul>

      {pages > 1 ? (
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="outline" size="sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>
            {t("previous")}
          </Button>
          <span className="text-xs text-muted-foreground">{t("pageOf", { page: current, pages })}</span>
          <Button type="button" variant="outline" size="sm" disabled={current >= pages} onClick={() => setPage(current + 1)}>
            {t("next")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function ReviewStep({
  plan,
  ctx,
  warnings,
  entityId,
  onEntity,
  ownerMap,
  onOwner,
  overrides,
  onOverride,
  importable,
  onStart,
  onBack,
}: {
  plan: ImportPlan;
  ctx: ImportContextResponse;
  warnings: XbbWarning[];
  entityId: string | null;
  onEntity: (id: string | null) => void;
  ownerMap: Record<string, string>;
  onOwner: (name: string, userId: string) => void;
  overrides: Record<string, PlanAction>;
  onOverride: (clientKey: string, action: PlanAction) => void;
  importable: number;
  onStart: () => void;
  onBack: () => void;
}) {
  const t = useTranslations("dataImport");
  return (
    <div className="space-y-4">
      <ImportCounts plan={plan} warnings={warnings.filter((w) => w.code !== "existingTruncated").length + (plan.truncated ? 1 : 0)} />
      <div className="max-w-sm space-y-1.5">
        <Label htmlFor="xbb-entity">{t("company.label")}</Label>
        <select
          id="xbb-entity"
          className={selectClass}
          value={entityId ?? ""}
          onChange={(e) => onEntity(e.target.value || null)}
        >
          {ctx.entities.map((entity) => (
            <option key={entity.id} value={entity.id}>
              {entity.name}
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">{t("company.hint")}</p>
      </div>
      <OwnerMappingPanel plan={plan} ctx={ctx} ownerMap={ownerMap} onChange={onOwner} />
      <WarningsList warnings={warnings} truncated={plan.truncated} />
      <ImportPreviewTable plan={plan} overrides={overrides} onOverride={onOverride} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={importable === 0}
          onClick={onStart}
          className="rounded-full bg-oboya-green text-white hover:bg-oboya-green/90"
        >
          {t("run.start")}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          {t("run.back")}
        </Button>
      </div>
    </div>
  );
}
