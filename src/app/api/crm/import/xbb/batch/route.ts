import { NextResponse } from "next/server";
import { ImportBatchRequestSchema, XBB_BATCH_BYTES_MAX, type ImportRowResult } from "@/lib/crm/import/contract";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RATE = { bucket: "import.xbb", max: 120, windowSeconds: 300 };

/** Reads the body with a hard byte cap (content-length is advisory only). */
async function readCapped(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > XBB_BATCH_BYTES_MAX) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > XBB_BATCH_BYTES_MAX) {
      try {
        await reader.cancel();
      } catch {
        // the oversize verdict stands even if the stream refuses to close
      }
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function POST(request: Request) {
  const guard = await crmGuard("setup_import", "create");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.visibilityScope !== "all") {
    return jsonError(403, "scope_all_required", "Full visibility is required");
  }

  const { data: allowed, error: limitError } = await guard.supabase.rpc("crm_rate_limit_hit", {
    p_bucket: RATE.bucket,
    p_max: RATE.max,
    p_window_seconds: RATE.windowSeconds,
  });
  if (limitError) return dbErrorResponse(limitError, "Import rate limit");
  if (allowed !== true) {
    const { data: wait } = await guard.supabase.rpc("crm_rate_limit_retry_after", {
      p_bucket: RATE.bucket,
      p_window_seconds: RATE.windowSeconds,
    });
    const retry = typeof wait === "number" && wait > 0 ? wait : RATE.windowSeconds;
    return NextResponse.json(
      { error: "Too many requests", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(retry) } }
    );
  }

  const text = await readCapped(request);
  if (text === null) return jsonError(413, "payload_too_large", "Payload too large");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return jsonError(400, "invalid_json", "Invalid JSON");
  }
  const parsed = ImportBatchRequestSchema.safeParse(json);
  if (!parsed.success) return jsonError(400, "invalid_body", "Invalid request body");
  const { rows, entityId } = parsed.data;

  const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
  const { data: owners, error: ownersError } = await guard.supabase
    .from("crm_users")
    .select("id")
    .in("id", ownerIds)
    .eq("status", "active");
  if (ownersError) return dbErrorResponse(ownersError, "Import owner check");
  const active = new Set((owners ?? []).map((o) => o.id));
  const invalid = rows.filter((r) => !active.has(r.ownerId)).map((r) => r.clientKey);
  if (invalid.length > 0) {
    return jsonError(400, "invalid_owner", "Invalid owner", { clientKeys: invalid });
  }

  if (entityId) {
    const { data: entity, error: entityError } = await guard.supabase
      .from("crm_entities")
      .select("id")
      .eq("id", entityId)
      .eq("active", true)
      .maybeSingle();
    if (entityError) return dbErrorResponse(entityError, "Import entity check");
    if (!entity) return jsonError(400, "invalid_entity", "Invalid company");
  }

  const { data, error } = await guard.supabase.rpc("crm_import_accounts_batch", {
    p_rows: rows,
    p_entity_id: entityId,
  });
  if (error) return dbErrorResponse(error, "Customer import");
  return NextResponse.json({ results: (data ?? []) as ImportRowResult[] });
}
