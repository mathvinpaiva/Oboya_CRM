/* eslint-disable @typescript-eslint/no-explicit-any -- untyped SQL result rows */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

// Real PostgreSQL in memory: every migration once, then the >= 20261128 files again (idempotency).
const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const U = { admin: id(11), ro: id(12) };
type Who = keyof typeof U;
type Res = { rows?: Record<string, any>[]; err?: string };

const s = async (sql: string, p?: unknown[]) => (await db.query<Record<string, any>>(sql, p)).rows;
async function as(role: string, sql: string, p?: unknown[], who?: Who): Promise<Res> {
  const claims = who ? JSON.stringify({ sub: U[who], role: "authenticated" }) : "";
  await db.exec(`set role ${role}; select set_config('request.jwt.claims', '${claims}', false)`);
  try {
    return { rows: (await db.query<Record<string, any>>(sql, p)).rows };
  } catch (e) {
    return { err: (e as Error).message };
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims','',false)");
  }
}
const svc = async (sql: string, p?: unknown[]) => {
  const r = await as("service_role", sql, p);
  if (r.err) throw new Error(r.err);
  return r.rows!;
};

const TS = "2026-11-30T12:00:00.123456+00:00";
const item = (pid: string, over: Record<string, unknown> = {}) => ({
  id: pid, sku: `SKU-${pid}`, status: "published", deletedAt: null, updatedAt: TS,
  name: { en: `Name ${pid}`, "pt-BR": "", es: "", "zh-CN": "" },
  shortDescription: { en: "", "pt-BR": "", es: "", "zh-CN": "" },
  brandId: null, categoryId: "cat1", subcategoryId: "", saleMode: "stock", moq: 1,
  prices: { BRL: 10, USD: 2 }, enabledCountries: { BR: true }, availability: { BR: true },
  stockStatus: "in_stock", stockQuantity: null, unlimitedStock: true, colorVariants: [], tags: ["a"], imageUrl: null,
  ...over,
});

const begin = async (mode = "incremental", lease = 120) =>
  (await svc("select crm_products_sync_begin($1,'cron',null,$2) r", [mode, lease]))[0].r;
const apply = async (token: string, items: unknown[], next: string | null, seen: string[] = []) =>
  (await svc("select crm_products_sync_apply_page($1,$2::jsonb,$3,$4,'[]'::jsonb) r", [token, JSON.stringify(items), seen, next]))[0].r;
const finish = async (token: string, status = "ok", code: string | null = null, retry: number | null = null) =>
  svc("select crm_products_sync_finish($1,$2,'{}'::jsonb,$3,null,$4)", [token, status, code, retry]);
/** begin -> one page -> finish. */
async function runOnce(mode: string, items: unknown[], next: string | null = null) {
  const b = await begin(mode);
  const r = await apply(b.token, items, next);
  await finish(b.token);
  return { b, r };
}
const state = async () => (await s("select * from crm_products_sync_state"))[0];
const prod = async (pid: string) => (await s("select *, to_char(website_updated_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US') us from crm_products where id=$1", [pid]))[0];

beforeAll(async () => {
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth; create schema extensions;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', email_confirmed_at timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub','')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select auth.jwt() ->> 'role' $$;
    grant usage on schema public, auth, extensions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter database template1 set search_path = public, extensions;
    set search_path = public, extensions;
  `);
  const dir = path.resolve("supabase/migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) await db.exec(readFileSync(path.join(dir, f), "utf8"));
  for (const f of files.filter((f) => f >= "20261128")) await db.exec(readFileSync(path.join(dir, f), "utf8"));
  for (const [k, v] of Object.entries(U)) await db.exec(`insert into auth.users (id,email) values ('${v}','${k}@x.com')`);
  await db.exec(`update crm_users set role='super_admin', status='active' where id='${U.admin}'; update crm_users set role='read_only', status='active' where id='${U.ro}'`);
}, 120_000);
afterAll(async () => { await db.close(); });

describe("migration", () => {
  it("adds the products module to the matrix and seeds one state row", async () => {
    const mx = (await s("select matrix from crm_access_control"))[0].matrix;
    expect([mx.super_admin.products, mx.sales_manager.products, mx.sales_rep.products, mx.read_only.products]).toEqual(["full", ["view"], ["view"], ["view"]]);
    expect((await s("select count(*)::int n from crm_products_sync_state"))[0].n).toBe(1);
  });
});

describe("upsert", () => {
  it("is idempotent: same page twice keeps updated_at and raw_payload, advances synced_at, keeps microseconds", async () => {
    const page = [item("p1"), item("p2", { sku: "" })];
    await runOnce("full", page);
    const a = await prod("p1");
    expect(a.us).toBe("2026-11-30 12:00:00.123456");
    expect(a.is_active).toBe(true);
    expect((await prod("p2")).sku).toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    const { r, b } = await runOnce("incremental", page);
    expect(b.mode).toBe("incremental");
    expect([r.upserted, r.unchanged]).toEqual([0, 2]);
    const c = await prod("p1");
    expect(c.updated_at).toEqual(a.updated_at);
    expect(c.raw_payload).toEqual(a.raw_payload);
    expect(c.synced_at.getTime()).toBeGreaterThan(a.synced_at.getTime());
    expect((await s("select count(*)::int n from crm_products"))[0].n).toBe(2);
  });

  it("is_active follows status and deletedAt; a changed payload updates the row", async () => {
    const { r } = await runOnce("incremental", [item("p1", { deletedAt: "2026-11-30T13:00:00+00:00", updatedAt: "2026-11-30T13:00:00+00:00" })]);
    expect(r.upserted).toBe(1);
    expect((await prod("p1")).is_active).toBe(false);
    await runOnce("incremental", [item("p1", { status: "draft", updatedAt: "2026-11-30T14:00:00+00:00" })]);
    expect((await prod("p1")).is_active).toBe(false);
    await runOnce("incremental", [item("p1", { updatedAt: "2026-11-30T15:00:00+00:00" })]);
    expect((await prod("p1")).is_active).toBe(true);
  });

  it("releases a sku held by another id", async () => {
    await runOnce("incremental", [item("p3", { sku: "SKU-p2x" })]);
    const { r } = await runOnce("incremental", [item("p4", { sku: "SKU-p2x" })]);
    expect(r.skuConflicts).toBe(1);
    const old = await prod("p3");
    expect(old.sku).toBeNull();
    expect(old.missing_since).not.toBeNull();
    expect(old.is_active).toBe(false);
    expect((await prod("p4")).sku).toBe("SKU-p2x");
  });
});

describe("sweep", () => {
  beforeAll(async () => {
    await db.exec("update crm_products_sync_state set last_sweep_completed_at = now()");
  });

  it("an incomplete sweep deactivates nothing; the completed one retires unseen rows and keeps them", async () => {
    const before = (await s("select count(*)::int n from crm_products"))[0].n;
    const b1 = await begin("full");
    expect(b1.mode).toBe("full");
    await apply(b1.token, [item("p1", { updatedAt: "2026-11-30T15:00:00+00:00" })], "page2");
    await finish(b1.token, "partial");
    expect((await s("select count(*)::int n from crm_products where missing_since is not null and id in ('p2')"))[0].n).toBe(0);
    expect((await state()).sweep_id).not.toBeNull();

    const b2 = await begin("incremental"); // a sweep in progress is resumed
    expect([b2.mode, b2.cursor, b2.sweepId]).toEqual(["full", "page2", b1.sweepId]);
    const r = await apply(b2.token, [item("p4", { sku: "SKU-p2x" })], null);
    await finish(b2.token);
    expect(r.deactivated).toBeGreaterThan(0);
    expect((await prod("p2")).missing_since).not.toBeNull();
    expect((await prod("p2")).is_active).toBe(false);
    expect((await prod("p1")).is_active).toBe(true);
    expect((await s("select count(*)::int n from crm_products"))[0].n).toBe(before);
    const st = await state();
    expect([st.sweep_id, st.incremental_cursor]).toEqual([null, "page2"]);
  });

  it("a reappearing id clears missing_since", async () => {
    await runOnce("incremental", [item("p2", { sku: "", updatedAt: "2026-11-30T16:00:00+00:00" })]);
    const p = await prod("p2");
    expect([p.missing_since, p.is_active]).toEqual([null, true]);
  });

  it("a sweep that saw nothing deactivates nothing and clears itself", async () => {
    const b = await begin("full");
    const r = await apply(b.token, [], null);
    await finish(b.token, "failed", "sweep_empty");
    expect(r.sweepEmpty).toBe(true);
    expect((await s("select count(*)::int n from crm_products where missing_since is not null and id in ('p1','p2')"))[0].n).toBe(0);
    const st = await state();
    expect([st.sweep_id, st.last_error_code]).toEqual([null, "sweep_empty"]);
  });

  it("the weekly sweep escalates an incremental run", async () => {
    await db.exec("update crm_products_sync_state set last_sweep_completed_at = now() - interval '8 days'");
    const b = await begin("incremental");
    expect(b.mode).toBe("full");
    await finish(b.token, "failed", "network");
    await db.exec("update crm_products_sync_state set sweep_id=null, sweep_cursor=null, last_sweep_completed_at = now()");
  });
});

describe("lock, errors and grants", () => {
  it("a second begin is skipped while the lease is live; an expired lease is taken over; a stale token is refused", async () => {
    const b = await begin("incremental");
    expect(await begin("incremental")).toEqual({ skipped: "locked" });
    await db.exec("update crm_products_sync_state set lock_expires_at = now() - interval '1 second'");
    const b2 = await begin("incremental");
    expect(b2.token).toBeTruthy();
    await expect(svc("select crm_products_sync_apply_page($1,'[]'::jsonb,'{}',null,'[]'::jsonb)", [b.token])).rejects.toThrow(/lock_lost/);
    await expect(finish(b.token)).rejects.toThrow(/lock_lost/);
    await finish(b2.token);
  });

  it("rate_limited sets retry_after_until and begin skips until then; cursor_rejected clears the cursor", async () => {
    const b = await begin("incremental");
    await finish(b.token, "partial", "rate_limited", 120);
    const skipped = await begin("incremental");
    expect(skipped.skipped).toBe("retry_after");
    await db.exec("update crm_products_sync_state set retry_after_until = null");
    const b2 = await begin("incremental");
    await apply(b2.token, [item("p1", { updatedAt: "2026-11-30T15:00:00+00:00" })], "abc_123");
    await finish(b2.token, "failed", "cursor_rejected");
    expect((await state()).incremental_cursor).toBeNull();
  });

  it("authenticated cannot touch the tables or the sync functions", async () => {
    for (const sql of [
      "select * from crm_products_sync_state",
      "update crm_products_sync_state set last_status='ok'",
      "insert into crm_products (id) values ('x')",
      "update crm_products set sku='x'",
      "delete from crm_products",
      "select crm_products_sync_begin('full','cron',null,120)",
      "select crm_products_sync_apply_page(null,'[]'::jsonb,'{}',null,'[]'::jsonb)",
      "select crm_products_sync_finish(null,'ok','{}'::jsonb,null,null,null)",
    ]) {
      const r = await as("authenticated", sql, undefined, "admin");
      expect(r.err, sql).toMatch(/permission denied/);
    }
    expect((await as("anon", "select * from crm_products")).err).toMatch(/permission denied/);
    // column-level grant: raw_payload and the sweep marker are not readable by clients
    for (const col of ["raw_payload", "last_seen_sweep_id", "select *"]) {
      const sql = col === "select *" ? "select * from crm_products" : `select ${col} from crm_products`;
      expect((await as("authenticated", sql, undefined, "admin")).err, sql).toMatch(/permission denied/);
    }
    const list = "select id, sku, name, category_id, subcategory_id, sale_mode, prices, is_active, image_url, synced_at, website_updated_at, short_description, brand_id, moq, enabled_countries, availability, stock_status, stock_quantity, unlimited_stock, color_variants, tags, website_status, website_deleted_at, missing_since from crm_products where search_text ilike '%name%' order by name->>'en' limit 5";
    expect((await as("authenticated", list, undefined, "admin")).err).toBeUndefined();
  });

  it("read access follows products.view; the status RPC hides error fields from read_only", async () => {
    expect((await as("authenticated", "select count(*)::int n from crm_products", undefined, "ro")).rows![0].n).toBeGreaterThan(0);
    await db.exec(`update crm_users set permission_overrides = '{"denies":{"products":["view"]}}' where id='${U.ro}'`);
    expect((await as("authenticated", "select count(*)::int n from crm_products", undefined, "ro")).rows![0].n).toBe(0);
    expect((await as("authenticated", "select crm_products_sync_status() r", undefined, "ro")).err).toMatch(/Not authorized/);
    await db.exec(`update crm_users set permission_overrides = '{}' where id='${U.ro}'`);

    await db.exec("update crm_products_sync_state set last_error_code='network', last_error_status=null");
    const ro = (await as("authenticated", "select crm_products_sync_status() r", undefined, "ro")).rows![0].r;
    const admin = (await as("authenticated", "select crm_products_sync_status() r", undefined, "admin")).rows![0].r;
    expect(ro).not.toHaveProperty("lastErrorCode");
    expect(admin.lastErrorCode).toBe("network");
    for (const k of ["incremental_cursor", "lock_token", "last_actor", "sweep_cursor"]) {
      expect(JSON.stringify(admin)).not.toContain(k);
    }
  });

  it("crm_product_categories runs as the caller", async () => {
    const rows = (await as("authenticated", "select * from crm_product_categories()", undefined, "ro")).rows!;
    expect(rows.length).toBeGreaterThan(0);
  });
});
