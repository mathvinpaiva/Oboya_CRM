import { NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/crm/industry-news/cron-auth";
import { runProductsSync } from "@/lib/crm/server/admin-only/products-sync";
import { dbErrorResponse } from "@/lib/crm/setup/api.server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Daily Vercel Cron (GET + `Authorization: Bearer $CRON_SECRET`). The runner escalates to a sweep when one is due. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json({ error: "Cron not configured", code: "not_configured" }, { status: 503 });
  }
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized", code: "unauthorized" }, { status: 401 });
  }
  try {
    const run = await runProductsSync({ mode: "incremental", trigger: "cron" });
    if (run.reason === "not_configured") return NextResponse.json({ status: "skipped", reason: "not_configured" });
    return NextResponse.json({ run }, { status: run.status === "failed" ? 502 : 200 });
  } catch (error) {
    return dbErrorResponse(error as { code?: string; message?: string }, "Products sync cron");
  }
}

export { GET as POST };
