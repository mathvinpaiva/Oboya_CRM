import { describe, expect, it } from "vitest";
import { runCatalogSync, type ApplyResult, type FetchPageResult, type SyncStore } from "../sync-runner";

const TS = "2026-11-30T12:00:00+00:00";
const mkItem = (id: string) => ({
  id, sku: id, status: "published", deletedAt: null, updatedAt: TS,
  name: { en: "N", "pt-BR": "", es: "", "zh-CN": "" }, shortDescription: { en: "", "pt-BR": "", es: "", "zh-CN": "" },
  brandId: null, categoryId: "", subcategoryId: "", saleMode: "stock", moq: 1, prices: {}, enabledCountries: {}, availability: {},
  stockStatus: "in_stock", stockQuantity: null, unlimitedStock: true, colorVariants: [], tags: [], imageUrl: null,
});
const page = (id: string, next: string | null): FetchPageResult => ({ ok: true, json: { items: [mkItem(id)], nextCursor: next } });

function fakeStore() {
  const st = { cursor: null as string | null, retryUntil: 0, locked: false, finishes: [] as unknown[] };
  const store: SyncStore = {
    async begin() {
      if (st.locked) return { skipped: "locked" };
      if (st.retryUntil > 0) return { skipped: "retry_after" };
      st.locked = true;
      return { token: "t", mode: "incremental", cursor: st.cursor, sweepId: null };
    },
    async applyPage(_t, p) {
      if (p.nextCursor) st.cursor = p.nextCursor;
      return { upserted: p.items.length, unchanged: 0, skuConflicts: 0, deactivated: 0, sweepEmpty: false } satisfies ApplyResult;
    },
    async finish(_t, f) {
      st.locked = false;
      if (f.errorCode === "cursor_rejected") st.cursor = null;
      if (f.errorCode === "rate_limited") st.retryUntil = f.retryAfterSeconds ?? 1;
      st.finishes.push(f);
    },
  };
  return { st, store };
}
const base = { mode: "incremental", trigger: "cron" } as const;

describe("runCatalogSync", () => {
  it("resumes after a mid-run failure and keeps the last non-null cursor on the last page", async () => {
    const { st, store } = fakeStore();
    const seen: (string | null)[] = [];
    let n = 0;
    const r1 = await runCatalogSync({ ...base, store, fetchPage: async (c) => { seen.push(c); return ++n === 1 ? page("a", "c1") : { ok: false, kind: "http", status: 500 }; } });
    expect([r1.status, r1.errorCode, st.cursor]).toEqual(["failed", "upstream_error", "c1"]);
    const r2 = await runCatalogSync({ ...base, store, fetchPage: async (c) => { seen.push(c); return page("b", null); } });
    expect(seen).toEqual([null, "c1", "c1"]);
    expect([r2.status, r2.done, st.cursor]).toEqual(["ok", true, "c1"]);
  });

  it("429 stops the run as partial with retry-after and the next begin is skipped", async () => {
    const { st, store } = fakeStore();
    let calls = 0;
    const r = await runCatalogSync({ ...base, store, fetchPage: async () => { calls++; return calls === 1 ? page("a", "c1") : { ok: false, kind: "http", status: 429, retryAfterSeconds: 120 }; } });
    expect([r.status, r.errorCode, calls, st.retryUntil]).toEqual(["partial", "rate_limited", 2, 120]);
    const r2 = await runCatalogSync({ ...base, store, fetchPage: async () => { throw new Error("no fetch"); } });
    expect([r2.status, r2.reason]).toEqual(["skipped", "retry_after"]);
  });

  it("429 before any page is skipped", async () => {
    const { store } = fakeStore();
    const r = await runCatalogSync({ ...base, store, fetchPage: async () => ({ ok: false, kind: "http", status: 429 }) });
    expect(r.status).toBe("skipped");
  });

  it("stops at the budget with done=false", async () => {
    const { store } = fakeStore();
    let t = 0;
    let calls = 0;
    const r = await runCatalogSync({
      ...base, store, now: () => t, budgetMs: 45_000,
      fetchPage: async () => { calls++; t += 20_000; return page(`p${calls}`, `c${calls}`); },
    });
    expect([r.status, r.done, calls]).toEqual(["partial", false, 2]);
  });

  it("400 with a cursor is cursor_rejected and clears it; a locked store is skipped", async () => {
    const { st, store } = fakeStore();
    st.cursor = "old";
    const r = await runCatalogSync({ ...base, store, fetchPage: async () => ({ ok: false, kind: "http", status: 400 }) });
    expect([r.errorCode, st.cursor]).toEqual(["cursor_rejected", null]);
    st.locked = true;
    expect((await runCatalogSync({ ...base, store, fetchPage: async () => page("a", null) })).reason).toBe("locked");
  });

  it("maps 401, bad envelope, network and db errors without leaking details", async () => {
    const run = (fetchPage: () => Promise<FetchPageResult>, store = fakeStore().store) => runCatalogSync({ ...base, store, fetchPage });
    expect((await run(async () => ({ ok: false, kind: "http", status: 401 }))).errorCode).toBe("unauthorized");
    expect((await run(async () => ({ ok: true, json: { items: 1 } }))).errorCode).toBe("invalid_response");
    expect((await run(async () => ({ ok: false, kind: "network" }))).errorCode).toBe("network");
    const bad = fakeStore().store;
    bad.applyPage = async () => { throw new Error("secret detail"); };
    const r = await run(async () => page("a", null), bad);
    expect(r.errorCode).toBe("db_error");
    expect(JSON.stringify(r)).not.toContain("secret");
    const lost = fakeStore().store;
    lost.applyPage = async () => { throw new Error("lock_lost"); };
    expect((await run(async () => page("a", null), lost)).errorCode).toBe("lock_lost");
  });
});
