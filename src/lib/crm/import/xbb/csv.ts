import type { ImportPlan, RunReport } from "./types";

function cell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Report of every row that was not created: UTF-8 with BOM, formula-injection safe. */
export function reportToCsv(
  plan: ImportPlan,
  report: RunReport,
  overrides: Record<string, "create" | "merge" | "skip"> = {}
): string {
  const results = new Map(report.results.map((r) => [r.clientKey, r]));
  const lines = [["file", "rows", "name", "status", "detail"]];
  for (const row of plan.rows) {
    const res = results.get(row.clientKey);
    let status: string = res?.status ?? "skipped";
    let detail = "";
    if (res) {
      detail = res.status === "error" ? (res.errorCode ?? "failed") : res.filledFields.join(" ");
    } else if (report.batchErrors[row.clientKey]) {
      status = "error";
      detail = report.batchErrors[row.clientKey];
    } else if (row.error) {
      status = "error";
      detail = row.error;
    } else if (report.cancelled && (overrides[row.clientKey] ?? row.action) !== "skip") {
      status = "cancelled";
    }
    if (status === "created") continue;
    const split = row.display.sources.map((s) => {
      const at = s.lastIndexOf(":");
      return [s.slice(0, at), s.slice(at + 1)];
    });
    lines.push([
      split.map((s) => s[0]).join("; "),
      split.map((s) => s[1]).join("; "),
      row.display.name,
      status,
      detail,
    ]);
  }
  return `\uFEFF${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`;
}
