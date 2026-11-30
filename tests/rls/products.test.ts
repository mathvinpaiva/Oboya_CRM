// Products: read-only mirror. Real user JWTs. Fixture rows use fixed ids and are
// upserted by the service role and never deleted (a stable, harmless mirror of nothing real).
import { beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { testEnv } from "../support/env";
import { anon, as, ctx, type Actor } from "./context";

const IDS = ["rls-fixture-product-1", "rls-fixture-product-2"];
let service: SupabaseClient;
const loc = { en: "RLS fixture", "pt-BR": "", es: "", "zh-CN": "" };
const row = (id: string) => ({
  id, sku: id.toUpperCase(), name: loc, short_description: loc, sale_mode: "stock", moq: 1,
  prices: { BRL: 1 }, stock_status: "in_stock", website_status: "published",
  website_updated_at: "2026-11-30T12:00:00.123456+00:00", synced_at: new Date().toISOString(),
  raw_payload: { id },
});
const ACTORS: Actor[] = ["admin", "ricardo", "lucas", "wei"];
const refused = async (p: PromiseLike<{ data: unknown; error: unknown }>) => {
  const { data, error } = await p;
  return !!error || (Array.isArray(data) ? data.length === 0 : !data);
};

beforeAll(async () => {
  const env = testEnv();
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await service.from("crm_products").upsert(IDS.map(row), { onConflict: "id" });
  expect(error).toBeNull();
});

describe("crm_products", () => {
  it.each(ACTORS)("%s reads both fixture rows", async (actor) => {
    const { data, error } = await as(actor).from("crm_products").select("id").in("id", IDS);
    expect(error).toBeNull();
    expect(data!.map((r) => r.id).sort()).toEqual(IDS);
  });

  it("anon reads nothing", async () => {
    expect(await refused(anon().from("crm_products").select("id").in("id", IDS))).toBe(true);
  });

  it.each(ACTORS)("%s cannot insert, update or delete", async (actor) => {
    const c = as(actor);
    expect(await refused(c.from("crm_products").insert({ ...row("rls-fixture-product-x") }).select("id"))).toBe(true);
    expect(await refused(c.from("crm_products").update({ sku: "HACK" }).eq("id", IDS[0]).select("id"))).toBe(true);
    expect(await refused(c.from("crm_products").delete().eq("id", IDS[0]).select("id"))).toBe(true);
  });
});

describe("sync state and functions", () => {
  it.each(ACTORS)("%s cannot read or update the sync state", async (actor) => {
    const c = as(actor);
    expect(await refused(c.from("crm_products_sync_state").select("id"))).toBe(true);
    expect(await refused(c.from("crm_products_sync_state").update({ last_status: "ok" }).eq("id", true).select("id"))).toBe(true);
  });

  it("authenticated cannot execute the sync functions", async () => {
    const { error } = await as("admin").rpc("crm_products_sync_begin", { p_mode: "full", p_trigger: "manual", p_actor: null, p_lease_seconds: 120 });
    expect(error).not.toBeNull();
  });

  it("authenticated and anon cannot run apply_page or finish", async () => {
    const apply = { p_token: "00000000-0000-4000-8000-000000000000", p_items: [], p_seen_ids: [], p_next_cursor: null, p_skip_samples: [] };
    const fin = { p_token: "00000000-0000-4000-8000-000000000000", p_status: "ok", p_counts: {}, p_error_code: null, p_error_status: null, p_retry_after_seconds: null };
    for (const c of [as("admin"), anon()]) {
      expect((await c.rpc("crm_products_sync_apply_page", apply)).error).not.toBeNull();
      expect((await c.rpc("crm_products_sync_finish", fin)).error).not.toBeNull();
    }
  });

  it("anon cannot call status or categories", async () => {
    expect((await anon().rpc("crm_products_sync_status")).error).not.toBeNull();
    expect((await anon().rpc("crm_product_categories")).error).not.toBeNull();
  });

  it("a user denied products.view by override sees 0 rows and gets 42501 from status", async () => {
    const id = ctx().users.wei;
    const { data: before } = await service.from("crm_users").select("permission_overrides").eq("id", id).single();
    try {
      const { error } = await service.from("crm_users").update({ permission_overrides: { denies: { products: ["view"] } } }).eq("id", id);
      expect(error).toBeNull();
      const rows = await as("wei").from("crm_products").select("id").in("id", IDS);
      expect(rows.data ?? []).toHaveLength(0);
      expect((await as("wei").rpc("crm_products_sync_status")).error?.code).toBe("42501");
    } finally {
      await service.from("crm_users").update({ permission_overrides: before?.permission_overrides ?? {} }).eq("id", id);
    }
  });

  it("status hides error fields from read_only and shows them to admin", async () => {
    const wei = await as("wei").rpc("crm_products_sync_status");
    expect(wei.error).toBeNull();
    expect(wei.data).not.toHaveProperty("lastErrorCode");
    const admin = await as("admin").rpc("crm_products_sync_status");
    expect(admin.error).toBeNull();
    expect(admin.data).toHaveProperty("lastErrorCode");
    expect(JSON.stringify(admin.data)).not.toMatch(/cursor|token/i);
  });
});
