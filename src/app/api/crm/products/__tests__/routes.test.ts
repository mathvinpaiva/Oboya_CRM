import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const guard = vi.fn();
const run = vi.fn();
const rpc = vi.fn();
vi.mock("@/lib/crm/server/require-crm-auth", () => ({ crmGuard: (...a: unknown[]) => guard(...a) }));
vi.mock("@/lib/crm/server/admin-only/products-sync", () => ({ runProductsSync: (...a: unknown[]) => run(...a) }));

import { GET } from "../cron/route";
import { POST } from "../sync/route";

const counts = { pages: 0, received: 0, upserted: 0, unchanged: 0, skipped: 0, skuConflicts: 0, deactivated: 0, done: false };
const req = (body: unknown, init: RequestInit = {}) =>
  new Request("http://x/api/crm/products/sync", { method: "POST", body: JSON.stringify(body), ...init });

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("cron", () => {
  const cron = (auth?: string) => new Request("http://x/api/crm/products/cron", { headers: auth ? { authorization: auth } : {} });

  it("503 without CRON_SECRET, 401 on a bad bearer", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(cron("Bearer x"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "right");
    expect((await GET(cron("Bearer wrong"))).status).toBe(401);
    expect((await GET(cron())).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("200 skipped/not_configured when the catalog env is missing; 502 on failure", async () => {
    vi.stubEnv("CRON_SECRET", "right");
    run.mockResolvedValueOnce({ status: "skipped", mode: "incremental", done: false, counts, reason: "not_configured" });
    const res = await GET(cron("Bearer right"));
    expect([res.status, await res.json()]).toEqual([200, { status: "skipped", reason: "not_configured" }]);
    run.mockResolvedValueOnce({ status: "failed", mode: "incremental", done: false, counts, errorCode: "network" });
    expect((await GET(cron("Bearer right"))).status).toBe(502);
  });
});

describe("sync", () => {
  const allow = (hit: boolean | null = true) => {
    rpc.mockResolvedValue({ data: hit, error: null });
    guard.mockResolvedValue({ supabase: { rpc }, user: { id: "u1" } });
  };

  it("403 without products.edit", async () => {
    guard.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    expect((await POST(req({ mode: "full" }))).status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it("400 on an invalid body, 429 when rate limited", async () => {
    allow();
    expect((await POST(req({ mode: "bogus" }))).status).toBe(400);
    expect((await POST(req({ mode: "full", extra: 1 }))).status).toBe(400);
    allow(false);
    expect((await POST(req({ mode: "full" }))).status).toBe(429);
    expect(rpc).toHaveBeenCalledWith("crm_rate_limit_hit", { p_bucket: "products.sync", p_max: 3, p_window_seconds: 300 });
  });

  it("503 not_configured, 409 locked, 200 ok", async () => {
    allow();
    run.mockResolvedValueOnce({ status: "skipped", mode: "full", done: false, counts, reason: "not_configured" });
    expect((await POST(req({ mode: "full" }))).status).toBe(503);
    run.mockResolvedValueOnce({ status: "skipped", mode: "full", done: false, counts, reason: "locked" });
    expect((await POST(req({ mode: "full" }))).status).toBe(409);
    run.mockResolvedValueOnce({ status: "ok", mode: "full", done: true, counts });
    expect((await POST(req({ mode: "full" }))).status).toBe(200);
    expect(run).toHaveBeenLastCalledWith({ mode: "full", trigger: "manual", actorId: "u1" });
  });
});
