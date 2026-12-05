import { NextResponse } from "next/server";
import { loadImportContext } from "@/lib/crm/import/context.server";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await crmGuard("setup_import", "create");
  if (guard instanceof NextResponse) return guard;
  if (guard.user.visibilityScope !== "all") {
    return jsonError(403, "scope_all_required", "Full visibility is required");
  }

  const { data: allowed, error: limitError } = await guard.supabase.rpc("crm_rate_limit_hit", {
    p_bucket: "import.xbb_ctx",
    p_max: 30,
    p_window_seconds: 300,
  });
  if (limitError) return dbErrorResponse(limitError, "Import rate limit");
  if (allowed !== true) {
    const { data: wait } = await guard.supabase.rpc("crm_rate_limit_retry_after", {
      p_bucket: "import.xbb_ctx",
      p_window_seconds: 300,
    });
    return NextResponse.json(
      { error: "Too many requests", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(typeof wait === "number" ? wait : 30) } }
    );
  }

  try {
    const context = await loadImportContext(guard.supabase, guard.user.id);
    return NextResponse.json(context, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return dbErrorResponse(error as { code?: string; message?: string }, "Import context");
  }
}
