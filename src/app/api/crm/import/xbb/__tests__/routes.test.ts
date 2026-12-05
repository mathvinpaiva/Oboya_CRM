import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const guard = vi.fn();
const rpc = vi.fn();
vi.mock("@/lib/crm/server/require-crm-auth", () => ({ crmGuard: (...a: unknown[]) => guard(...a) }));
vi.mock("@/lib/crm/import/context.server", () => ({
  loadImportContext: async () => ({ me: { id: "u1" }, users: [], entities: [], accounts: [], truncated: false }),
}));

import { XBB_BATCH_BYTES_MAX } from "@/lib/crm/import/contract";
import { GET } from "../context/route";
import { POST } from "../batch/route";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://x/api/crm/import/xbb/batch", { method: "POST", body, headers });

beforeEach(() => {
  vi.resetAllMocks();
  rpc.mockResolvedValue({ data: true, error: null });
  guard.mockResolvedValue({ supabase: { rpc }, user: { id: "u1", visibilityScope: "all" } });
});

describe("batch", () => {
  it("413 on an oversized body even without a content-length", async () => {
    const res = await POST(post("x".repeat(XBB_BATCH_BYTES_MAX + 1)));
    expect(res.status).toBe(413);
  });

  it("429 carries the remaining window seconds", async () => {
    rpc.mockImplementation(async (name: string) =>
      name === "crm_rate_limit_hit" ? { data: false, error: null } : { data: 42, error: null }
    );
    const res = await POST(post("{}"));
    expect([res.status, res.headers.get("Retry-After")]).toEqual([429, "42"]);
  });

  it("400 on invalid JSON", async () => {
    expect((await POST(post("{nope"))).status).toBe(400);
  });
});

describe("context", () => {
  it("is no-store", async () => {
    const res = await GET();
    expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "no-store"]);
  });
  it("429 when rate limited", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await GET()).status).toBe(429);
  });
});
