import { XBB_BATCH_BYTES_MAX, XBB_BATCH_MAX, type ImportAccountRow, type ImportBatchRequest } from "../contract";
import type { ImportPlan } from "./types";

/** Shapes the plan into server batches. Error rows, skipped rows and invalid overrides are never sent. */
export function toBatches(
  plan: ImportPlan,
  ownerMap: Record<string, string>,
  overrides: Record<string, "create" | "merge" | "skip">,
  entityId: string | null,
  meId: string
): ImportBatchRequest[] {
  const auto = new Map(plan.ownerNames.map((o) => [o.name, o.autoUserId]));
  const rows: { row: ImportAccountRow; bytes: number }[] = [];
  for (const r of plan.rows) {
    if (r.error) continue;
    let action = overrides[r.clientKey] ?? r.action;
    if (action === "merge" && !r.match) action = r.action === "merge" ? "create" : r.action;
    if (action === "skip") continue;
    const name = r.display.ownerName;
    const row: ImportAccountRow = {
      clientKey: r.clientKey,
      action,
      matchId: action === "merge" ? (r.match?.accountId ?? null) : null,
      externalRef: r.externalRef,
      ownerId: ownerMap[name] || auto.get(name) || meId,
      fields: r.fields,
      contacts: r.contacts,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(row)).length + 1;
    if (bytes + 256 > XBB_BATCH_BYTES_MAX) continue; // envelope allowance; planned as a row error (rowTooLarge) by buildImportPlan
    rows.push({ row, bytes });
  }
  const batches: ImportBatchRequest[] = [];
  let cur: ImportAccountRow[] = [];
  let size = 256; // envelope allowance
  for (const { row, bytes } of rows) {
    if (cur.length >= XBB_BATCH_MAX || (cur.length && size + bytes > XBB_BATCH_BYTES_MAX)) {
      batches.push({ entityId, rows: cur });
      cur = [];
      size = 256;
    }
    cur.push(row);
    size += bytes;
  }
  if (cur.length) batches.push({ entityId, rows: cur });
  return batches;
}
