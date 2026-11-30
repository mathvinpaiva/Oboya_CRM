import { NextResponse } from "next/server";
import { SyncRequestSchema } from "@/lib/crm/products/api-contract";
import { runProductsSync } from "@/lib/crm/server/admin-only/products-sync";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";
import { dbErrorResponse, jsonError, parseBody } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** "Sync now": products.edit (super admin by default), 3 runs per 5 minutes per user. */
export async function POST(request: Request) {
  const guard = await crmGuard("products", "edit");
  if (guard instanceof NextResponse) return guard;

  const { data: allowed, error: limitError } = await guard.supabase.rpc("crm_rate_limit_hit", {
    p_bucket: "products.sync",
    p_max: 3,
    p_window_seconds: 300,
  });
  if (limitError) return dbErrorResponse(limitError, "Products sync rate limit");
  if (allowed !== true) return jsonError(429, "rate_limited", "Too many requests");

  const body = await parseBody(request, SyncRequestSchema);
  if (body instanceof NextResponse) return body;

  try {
    const run = await runProductsSync({ mode: body.data.mode, trigger: "manual", actorId: guard.user.id });
    if (run.reason === "not_configured") return jsonError(503, "not_configured", "Catalog sync is not configured");
    const status = run.status === "failed" ? 502 : run.reason === "locked" ? 409 : 200;
    return NextResponse.json({ run }, { status });
  } catch (error) {
    return dbErrorResponse(error as { code?: string; message?: string }, "Products sync");
  }
}
