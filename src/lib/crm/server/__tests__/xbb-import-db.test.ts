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
const U = { admin: id(11), ro: id(12), off: id(13), rep: id(14), mgr: id(15) };
type Who = keyof typeof U;
type Res = { rows?: Record<string, any>[]; err?: string; code?: string };
const ENTITY = "00000000-0000-4000-8000-000000000201";

const s = async (sql: string, p?: unknown[]) => (await db.query<Record<string, any>>(sql, p)).rows;
async function as(who: Who, sql: string, p?: unknown[]): Promise<Res> {
  const claims = JSON.stringify({ sub: U[who], role: "authenticated" });
  await db.exec(`set role authenticated; select set_config('request.jwt.claims', '${claims}', false)`);
  try {
    return { rows: (await db.query<Record<string, any>>(sql, p)).rows };
  } catch (e) {
    return { err: (e as Error).message, code: (e as { code?: string }).code };
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims','',false)");
  }
}

const row = (key: string, over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({
  clientKey: key,
  action: "create",
  matchId: null,
  externalRef: `xbb:${key}`,
  ownerId: U.admin,
  fields: { name: `Acme ${key}`, type: "prospect", phone: "+1 555 0100 77", countryCode: "EC", ...fields },
  contacts: [],
  ...over,
});
const batch = async (rows: unknown[], who: Who = "admin") => {
  const r = await as(who, "select crm_import_accounts_batch($1::jsonb, $2::uuid) r", [JSON.stringify(rows), ENTITY]);
  return r.err ? r : { results: r.rows![0].r as any[] };
};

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
  await db.exec(`
    update crm_users set role='super_admin', status='active' where id='${U.admin}';
    update crm_users set role='read_only', status='active' where id='${U.ro}';
    update crm_users set role='sales_rep', status='disabled' where id='${U.off}';
    update crm_users set role='sales_rep', status='active' where id='${U.rep}';
    update crm_users set role='sales_manager', status='active' where id='${U.mgr}'`);
}, 120_000);
afterAll(async () => { await db.close(); });

describe("migration", () => {
  it("adds setup_import to the matrix (super_admin only)", async () => {
    const mx = (await s("select matrix from crm_access_control"))[0].matrix;
    expect([mx.super_admin.setup_import, mx.sales_manager.setup_import, mx.sales_rep.setup_import, mx.read_only.setup_import])
      .toEqual(["full", "none", "none", "none"]);
  });

  it("enforces unique live external_ref; a soft-deleted holder does not block", async () => {
    await db.exec(`insert into crm_accounts (name, owner_id, external_ref) values ('A1','${U.admin}','dup:1')`);
    await expect(db.exec(`insert into crm_accounts (name, owner_id, external_ref) values ('A2','${U.admin}','dup:1')`)).rejects.toThrow();
    await db.exec(`update crm_accounts set deleted_at = now() where external_ref='dup:1'`);
    await db.exec(`insert into crm_accounts (name, owner_id, external_ref) values ('A3','${U.admin}','dup:1')`);
  });

  it("pre-flight raises on seeded duplicates", async () => {
    await db.exec("drop index crm_accounts_external_ref_uq");
    await db.exec(`insert into crm_accounts (name, owner_id, external_ref) values ('A4','${U.admin}','dup:1')`);
    const file = readFileSync(path.resolve("supabase/migrations/20261205000000_crm_xbb_import.sql"), "utf8");
    await expect(db.exec(file)).rejects.toThrow(/duplicate live/);
    await db.exec(`delete from crm_accounts where name='A4'`);
    await db.exec(file); // re-applies cleanly and rebuilds the index
  });
});

describe("crm_import_accounts_batch", () => {
  it("creates account, contacts and the primary entity link; audit rows are written", async () => {
    const contacts = [
      { firstName: "Ana", lastName: "Silva", email: "Ana@Acme.com" },
      { lastName: "Solo" },
    ];
    const res: any = await batch([row("c1", { contacts })]);
    expect(res.results[0]).toMatchObject({ status: "created", contactsCreated: 2, contactsSkipped: 0, errorCode: null });
    const acc = res.results[0].accountId;
    expect((await s("select is_primary from crm_account_entities where account_id=$1 and entity_id=$2", [acc, ENTITY]))[0].is_primary).toBe(true);
    const ct = await s("select owner_id, email from crm_contacts where account_id=$1 order by last_name", [acc]);
    expect(ct).toHaveLength(2);
    expect(ct[0].owner_id).toBe(U.admin);
    expect((await s("select count(*)::int n from crm_audit_logs where record_id=$1", [acc]))[0].n).toBeGreaterThan(0);
  });

  it("re-sending the same batch is unchanged and creates nothing; duplicate contacts are skipped", async () => {
    const contacts = [{ firstName: "Ana", lastName: "Silva", email: "ana@acme.com" }, { lastName: "solo" }];
    const before = (await s("select count(*)::int n from crm_accounts"))[0].n;
    const res: any = await batch([row("c1", { contacts })]);
    expect(res.results[0]).toMatchObject({ status: "unchanged", contactsCreated: 0, contactsSkipped: 2, filledFields: [] });
    expect((await s("select count(*)::int n from crm_accounts"))[0].n).toBe(before);
  });

  it("merge fills only empty columns and never touches name, type or owner", async () => {
    const [{ id: acc }] = await s(
      `insert into crm_accounts (name, type, phone, owner_id, external_ref) values ('Keep Name','customer','x','${U.ro}','xbb:m1') returning id`
    );
    const res: any = await batch([
      row("m1", { action: "merge", matchId: acc, externalRef: "xbb:other", ownerId: U.admin }, {
        name: "New Name", type: "prospect", phone: "999999999", email: "a@b.co",
      }),
    ]);
    expect(res.results[0]).toMatchObject({ status: "updated", filledFields: ["email", "country_code"] });
    const a = (await s("select * from crm_accounts where id=$1", [acc]))[0];
    expect([a.name, a.type, a.phone, a.owner_id, a.email, a.external_ref]).toEqual(["Keep Name", "customer", "x", U.ro, "a@b.co", "xbb:m1"]);
  });

  it("merge fills only email when the other fields are already set", async () => {
    const [{ id: acc }] = await s(
      `insert into crm_accounts (name, phone, country_code, owner_id) values ('Only Email','x','EC','${U.admin}') returning id`
    );
    const res: any = await batch([row("m2", { action: "merge", matchId: acc }, { phone: "123456789", email: "e@x.co" })]);
    expect(res.results[0].filledFields).toEqual(["email"]);
    expect((await s("select phone from crm_accounts where id=$1", [acc]))[0].phone).toBe("x");
  });

  it("a conflicting create falls back to the holder (fill-empty)", async () => {
    const res: any = await batch([row("c1", {}, { email: "late@acme.com" })]);
    expect(res.results[0]).toMatchObject({ status: "updated", filledFields: ["email"] });
  });

  it("invalid, unknown and inactive owners fail only their row", async () => {
    const res: any = await batch([
      row("o1", { ownerId: U.off }),
      row("o2", { ownerId: id(99) }),
      row("o3"),
    ]);
    expect(res.results.map((r: any) => [r.status, r.errorCode])).toEqual([
      ["error", "invalid_owner"], ["error", "invalid_owner"], ["created", null],
    ]);
  });

  it("a soft-deleted or unknown matchId returns match_not_found", async () => {
    const [{ id: acc }] = await s(`insert into crm_accounts (name, owner_id, deleted_at) values ('Gone','${U.admin}', now()) returning id`);
    const res: any = await batch([row("g1", { action: "merge", matchId: acc }), row("g2", { action: "merge", matchId: id(98) })]);
    expect(res.results.map((r: any) => r.errorCode)).toEqual(["match_not_found", "match_not_found"]);
  });

  it("rejects 26 rows with 22023 and a session without setup_import with 42501", async () => {
    const many = Array.from({ length: 26 }, (_, i) => row(`z${i}`));
    expect(((await batch(many)) as Res).code).toBe("22023");
    expect(((await batch([row("n1")], "ro")) as Res).code).toBe("42501");
  });

  it("does not echo server error text", async () => {
    const res: any = await batch([row("e1", {}, { name: "x".repeat(300) })]);
    expect(res.results[0]).toMatchObject({ status: "error", errorCode: "constraint" });
    expect(JSON.stringify(res)).not.toMatch(/violates|check constraint/);
  });

  it("a ref pre-claimed by another user is a duplicate: holder untouched, no contacts added", async () => {
    const [{ id: acc }] = await s(
      `insert into crm_accounts (name, owner_id, created_by, external_ref) values ('Claimed','${U.rep}','${U.rep}','xbb:claim') returning id`
    );
    const res: any = await batch([row("claim", { contacts: [{ lastName: "Intruder" }] }, { email: "x@y.co" })]);
    expect(res.results[0]).toMatchObject({ status: "error", errorCode: "duplicate", contactsCreated: 0 });
    expect((await s("select count(*)::int n from crm_contacts where account_id=$1", [acc]))[0].n).toBe(0);
    expect((await s("select email from crm_accounts where id=$1", [acc]))[0].email).toBeNull();
  });

  it("reserves the xbb: prefix: a rep cannot insert, retarget or clear it; ordinary refs still work", async () => {
    const ins = await as("rep", `insert into crm_accounts (name, owner_id, external_ref) values ('Rsv', '${U.rep}', 'xbb:rsv')`);
    expect([ins.code, ins.err]).toEqual(["42501", "Reserved external_ref"]);
    const [{ id: acc }] = await s(
      `insert into crm_accounts (name, owner_id, created_by, external_ref) values ('RepOwn','${U.rep}','${U.rep}','plain:1') returning id`
    );
    const up = await as("rep", "update crm_accounts set external_ref='xbb:target' where id=$1", [acc]);
    expect([up.code, up.err]).toEqual(["42501", "Reserved external_ref"]);
    expect((await as("rep", "update crm_accounts set external_ref='plain:2' where id=$1", [acc])).err).toBeUndefined();
    const [{ id: held }] = await s(
      `insert into crm_accounts (name, owner_id, created_by, external_ref) values ('RepHeld','${U.rep}','${U.rep}','xbb:held') returning id`
    );
    const clr = await as("rep", "update crm_accounts set external_ref=null where id=$1", [held]);
    expect([clr.code, clr.err]).toEqual(["42501", "Reserved external_ref"]);
  });

  it("a holder retargeted or reassigned away from the planned owner is a duplicate", async () => {
    const first: any = await batch([row("rt1")]);
    const acc = first.results[0].accountId;
    await s("update crm_accounts set owner_id=$1 where id=$2", [U.rep, acc]);
    const res: any = await batch([row("rt1", { contacts: [{ lastName: "Intruder" }] })]);
    expect(res.results[0]).toMatchObject({ status: "error", errorCode: "duplicate" });
    expect((await s("select count(*)::int n from crm_contacts where account_id=$1", [acc]))[0].n).toBe(0);
  });

  it("crm_rate_limit_retry_after reads only the caller's own bucket", async () => {
    await as("admin", "select crm_rate_limit_hit('import.xbb_t', 5, 300)");
    const own = await as("admin", "select crm_rate_limit_retry_after('import.xbb_t', 300) r");
    expect(own.rows![0].r).toBeGreaterThan(0);
    const other = await as("rep", "select crm_rate_limit_retry_after('import.xbb_t', 300) r");
    expect(other.rows![0].r).toBeNull();
  });

  it("a granted user whose role is not scope all is refused with 42501", async () => {
    await db.exec(`update crm_access_control set matrix = jsonb_set(matrix, '{sales_manager,setup_import}', '"full"')`);
    const own = await batch([row("sc1")], "mgr");
    await db.exec(`update crm_access_control set matrix = jsonb_set(matrix, '{sales_manager,setup_import}', '"none"')`);
    expect((own as Res).code).toBe("42501");
  });

  it("rejects an unknown or inactive entity with 22023", async () => {
    const r = await as("admin", "select crm_import_accounts_batch($1::jsonb, $2::uuid) r", [JSON.stringify([row("en1")]), id(97)]);
    expect(r.code).toBe("22023");
  });
});
