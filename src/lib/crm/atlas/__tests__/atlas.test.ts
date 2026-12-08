import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authenticateAtlas, atlasSignatureHeader, secretForCountry, signedBytes } from "../signature";
import { normalizeName, normalizeRegistration, sameCity, atlasRefCountry } from "../normalize";
import { parseAccountsQuery, parseLookup, parseSend } from "../schema";
import { buildStatus, pickOpportunity, type OpportunityRow } from "../status";
import { accountsPage, listEntities, lookup, sendCompany } from "../service";

// ---------------------------------------------------------------------------------------------------------------------
// signature
// ---------------------------------------------------------------------------------------------------------------------

const NOW = 1_800_000_000;
const ENV = { ATLAS_INTEGRATION_SECRET_ZA: "za-secret", ATLAS_INTEGRATION_SECRET_BR: "br-secret" };

function signed(over: Partial<{ secret: string; method: string; path: string; country: string; body: string; t: number }> = {}) {
  const o = { secret: "za-secret", method: "POST", path: "/api/inbound/atlas/send", country: "ZA", body: '{"a":1}', t: NOW, ...over };
  return atlasSignatureHeader(o.secret, o.method, o.path, o.country, o.body, o.t);
}

function auth(over: Partial<Parameters<typeof authenticateAtlas>[0]> = {}) {
  return authenticateAtlas({
    env: ENV,
    method: "POST",
    pathWithQuery: "/api/inbound/atlas/send",
    countryHeader: "ZA",
    signatureHeader: signed(),
    rawBody: Buffer.from('{"a":1}'),
    nowSeconds: NOW,
    ...over,
  });
}

describe("atlas signature", () => {
  it("accepts a request signed with the secret of its country", () => {
    expect(auth()).toEqual({ ok: true, country: "ZA" });
  });

  it("rejects another route, other query parameters, another method or another body", () => {
    expect(auth({ pathWithQuery: "/api/inbound/atlas/lookup" })).toEqual({ ok: false, status: 401 });
    expect(auth({ method: "GET" })).toEqual({ ok: false, status: 401 });
    expect(auth({ rawBody: Buffer.from('{"a":2}') })).toEqual({ ok: false, status: 401 });
    const get = atlasSignatureHeader("za-secret", "GET", "/api/inbound/atlas/accounts?limit=10", "ZA", "", NOW);
    expect(auth({ method: "GET", pathWithQuery: "/api/inbound/atlas/accounts?limit=10", signatureHeader: get, rawBody: Buffer.alloc(0) }).ok).toBe(true);
    expect(auth({ method: "GET", pathWithQuery: "/api/inbound/atlas/accounts?limit=200", signatureHeader: get, rawBody: Buffer.alloc(0) }).ok).toBe(false);
  });

  it("keeps the countries apart: the secret of one country does not sign for another", () => {
    // signed with the Brazilian secret but claiming ZA
    expect(auth({ signatureHeader: signed({ secret: "br-secret" }) })).toEqual({ ok: false, status: 401 });
    // signed for BR with the BR secret but the header says ZA
    expect(auth({ signatureHeader: signed({ secret: "br-secret", country: "BR" }) })).toEqual({ ok: false, status: 401 });
    expect(auth({ countryHeader: "BR", signatureHeader: signed({ secret: "br-secret", country: "BR" }) })).toEqual({ ok: true, country: "BR" });
  });

  it("rejects an expired timestamp, a missing signature, a bad country and an unconfigured country", () => {
    expect(auth({ nowSeconds: NOW + 301 })).toEqual({ ok: false, status: 401 });
    expect(auth({ signatureHeader: null })).toEqual({ ok: false, status: 401 });
    expect(auth({ countryHeader: "ZAF" })).toEqual({ ok: false, status: 400 });
    expect(auth({ countryHeader: null })).toEqual({ ok: false, status: 400 });
    // a country with no secret looks like a bad signature: the answer does not reveal which countries are configured
    expect(auth({ env: {} })).toEqual({ ok: false, status: 401 });
    expect(secretForCountry(ENV, "za")).toBeNull(); // lower case is not a country code
  });

  it("uses one shared secret for every country, unless a country has its own", () => {
    const shared = { ATLAS_INTEGRATION_SECRET: "one-for-all" };
    expect(secretForCountry(shared, "ZA")).toBe("one-for-all");
    expect(secretForCountry(shared, "BR")).toBe("one-for-all");
    expect(secretForCountry({ ...shared, ATLAS_INTEGRATION_SECRET_ZA: "za-own" }, "ZA")).toBe("za-own");
    expect(secretForCountry({ ...shared, ATLAS_INTEGRATION_SECRET_ZA: "za-own" }, "BR")).toBe("one-for-all");
    const h = atlasSignatureHeader("one-for-all", "POST", "/api/inbound/atlas/send", "BR", "{}", NOW);
    expect(auth({ env: shared, countryHeader: "BR", signatureHeader: h, rawBody: Buffer.from("{}") })).toEqual({ ok: true, country: "BR" });
  });

  it("produces the header Oboya Atlas (Go) produces: one test vector, asserted in both repositories", () => {
    // backend/internal/crm/client_test.go (oboyaatlas) asserts the same header for the same inputs
    expect(signed()).toBe("t=1800000000,v1=a213fb67df823609ad69eb6260bcbd456099821812cf7c81e2bd268a348fac4e");
  });

  it("signs method, path and country in front of the body", () => {
    expect(signedBytes("post", "/p?q=1", "ZA", "BODY").toString()).toBe("POST\n/p?q=1\nZA\nBODY");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// normalize / schema / status
// ---------------------------------------------------------------------------------------------------------------------

describe("atlas normalize", () => {
  it("compares registration numbers without punctuation or case", () => {
    expect(normalizeRegistration("2015/123456/07")).toBe("201512345607");
    expect(normalizeRegistration("2015 123456 07")).toBe("201512345607");
    expect(normalizeRegistration("11.222.333/0001-81")).toBe("11222333000181");
    expect(normalizeRegistration(undefined)).toBe("");
  });

  it("drops legal suffixes, accents and punctuation from names", () => {
    expect(normalizeName("Flores (Pty) Ltd")).toBe("flores");
    expect(normalizeName("FLORES LTDA.")).toBe("flores");
    expect(normalizeName("Café & Flores S.A.")).toBe("cafe and flores");
    expect(normalizeName(null)).toBe("");
  });

  it("knows when two cities agree, differ, or cannot be compared", () => {
    expect(sameCity("Cape Town", "CAPE TOWN")).toBe(true);
    expect(sameCity("Cape Town", "Durban")).toBe(false);
    expect(sameCity("", "Durban")).toBeNull();
  });

  it("reads the country of an Atlas reference", () => {
    expect(atlasRefCountry("atlas:ZA:12345")).toBe("ZA");
    expect(atlasRefCountry("rfq:12345")).toBeNull();
  });
});

const ENTITY_INTL = "00000000-0000-4000-8000-000000000201";
const ENTITY_BR = "00000000-0000-4000-8000-000000000202";
const validSend = {
  atlasRef: "atlas:ZA:1001",
  entityId: ENTITY_INTL,
  userEmail: "Seller@Oboya.com",
  company: { name: "Green Nursery (Pty) Ltd", registration: "2015 123456 07", city: "Stellenbosch", state: "WC", phone: "+27 21 555 0000", lens: "Oboya Horticulture", fit: 72 },
};

describe("atlas schema", () => {
  it("accepts a company and lowercases the user e-mail", () => {
    const r = parseSend(validSend);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.userEmail).toBe("seller@oboya.com");
      expect(r.data.confirmSimilar).toBe(false);
    }
  });

  it("refuses a bad reference, entity, e-mail or empty name, and reports paths without values", () => {
    for (const bad of [
      { ...validSend, atlasRef: "atlas:ZAF:1" },
      { ...validSend, entityId: "x" },
      { ...validSend, userEmail: "nope" },
      { ...validSend, company: { ...validSend.company, name: " " } },
    ]) {
      const r = parseSend(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(JSON.stringify(r.issues)).not.toContain("nope");
    }
  });

  it("parses lookup and accounts queries", () => {
    expect(parseLookup({ atlasRef: "atlas:ZA:1", company: { name: "A" } }).ok).toBe(true);
    const q = parseAccountsQuery({});
    expect(q.ok && q.data.limit).toBe(100);
    expect(parseAccountsQuery({ limit: "500" }).ok).toBe(false);
    expect(parseAccountsQuery({ limit: "101" }).ok).toBe(false);
  });

  it("refuses a wildcard in the user e-mail and drops unsafe websites and malformed company e-mails", () => {
    expect(parseSend({ ...validSend, userEmail: "*@oboya.com" }).ok).toBe(false);
    expect(parseSend({ ...validSend, userEmail: "a%@oboya.com" }).ok).toBe(false);
    const r = parseSend({ ...validSend, company: { ...validSend.company, website: "javascript:alert(1)", email: "not-an-email" } });
    expect(r.ok && r.data.company.website).toBeUndefined();
    expect(r.ok && r.data.company.email).toBeUndefined();
    const ok = parseSend({ ...validSend, company: { ...validSend.company, website: "green.example.co.za", email: "Info@Green.example" } });
    expect(ok.ok && ok.data.company.website).toBe("https://green.example.co.za");
    expect(ok.ok && ok.data.company.email).toBe("info@green.example");
  });
});

describe("atlas status", () => {
  const open = (id: string, updated: string, label = "Prospecting"): OpportunityRow => ({ id, account_id: "a", owner_id: "u2", updated_at: updated, stage: { label, kind: "open" } });
  const lost: OpportunityRow = { id: "l", account_id: "a", owner_id: "u3", updated_at: "2026-12-05T00:00:00Z", stage: { label: "Closed lost", kind: "lost" } };

  it("takes the latest open opportunity, else the latest closed one", () => {
    expect(pickOpportunity([lost, open("o1", "2026-12-01T00:00:00Z"), open("o2", "2026-12-03T00:00:00Z", "Qualification")])?.id).toBe("o2");
    expect(pickOpportunity([lost])?.id).toBe("l");
    expect(pickOpportunity([])).toBeNull();
  });

  it("builds the status with the owner of the opportunity and a link to the account", () => {
    const s = buildStatus({
      match: "exact",
      account: { id: "a", name: "Acme", owner_id: "u1" },
      opportunities: [open("o1", "2026-12-01T00:00:00Z")],
      ownerNames: new Map([["u1", "Ana"], ["u2", "Bruno"]]),
      lastActivityAt: "2026-12-04T10:00:00Z",
      siteUrl: "https://crm.example.com/",
      score: 0.9123,
    });
    expect(s).toMatchObject({ ownerName: "Bruno", stage: { label: "Prospecting", kind: "open" }, url: "https://crm.example.com/accounts/a", score: 0.91 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// service, against an in-memory database
// ---------------------------------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;

/** Trigram similarity as pg_trgm computes it (words padded with two spaces in front and one behind). */
function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean)) {
    const p = `  ${word} `;
    for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  }
  return out;
}
function similarity(a: string, b: string): number {
  const x = trigrams(a);
  const y = trigrams(b);
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return common / (x.size + y.size - common || 1);
}

class Query implements PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> {
  private filters: ((r: Row) => boolean)[] = [];
  private op: "select" | "insert" | "update" = "select";
  private payload: Row = {};
  private wantSingle = false;
  private sorts: { col: string; asc: boolean }[] = [];
  private cap?: number;
  private cols = "";
  constructor(private db: FakeDb, private table: string) {}

  select(cols = "*") { this.cols = cols; return this; }
  insert(row: Row) { this.op = "insert"; this.payload = row; return this; }
  update(patch: Row) { this.op = "update"; this.payload = patch; return this; }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
  in(c: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[c])); return this; }
  is(c: string, v: null) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
  gt(c: string, v: string) { this.filters.push((r) => String(r[c]) > v); return this; }
  ilike(c: string, pattern: string) {
    const want = pattern.replace(/\\(.)/g, "$1").toLowerCase();
    this.filters.push((r) => String(r[c] ?? "").toLowerCase() === want);
    return this;
  }
  order(c: string, o: { ascending?: boolean } = {}) { this.sorts.push({ col: c, asc: o.ascending !== false }); return this; }
  limit(n: number) { this.cap = n; return this; }
  single() { this.wantSingle = true; return this; }

  private withRelations(r: Row): Row {
    const out = { ...r };
    if (this.cols.includes("stage:crm_pipeline_stages")) out.stage = this.db.tables.crm_pipeline_stages.find((s) => s.id === r.stage_id) ?? null;
    if (this.cols.includes("role:crm_roles")) out.role = this.db.tables.crm_roles.find((x) => x.id === r.role) ?? null;
    return out;
  }

  private run(): { data: unknown; error: { code?: string; message: string } | null } {
    const rows = this.db.tables[this.table];
    if (this.op === "insert") {
      const ref = this.payload.external_ref;
      if (this.db.failInsert === this.table) return { data: null, error: { message: "boom" } };
      if (ref && rows.some((r) => r.external_ref === ref && !r.deleted_at)) return { data: null, error: { code: "23505", message: "duplicate" } };
      const row: Row = { id: `${this.table}-${rows.length + 1}`, deleted_at: null, updated_at: "2026-12-07T00:00:00Z", ...this.payload };
      if (this.table === "crm_accounts") row.tax_id_norm = String(row.tax_id ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      rows.push(row);
      return { data: this.wantSingle ? { id: row.id } : [{ id: row.id }], error: null };
    }
    const hit = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === "update") {
      if (this.db.failUpdate === this.table) return { data: null, error: { message: "update boom" } };
      for (const r of hit) Object.assign(r, this.payload);
      return { data: null, error: null };
    }
    let out = hit.map((r) => this.withRelations(r));
    if (this.sorts.length > 0) {
      out = out.sort((a, b) => {
        for (const s of this.sorts) {
          const x = a[s.col] as number | string | boolean;
          const y = b[s.col] as number | string | boolean;
          if (x === y) continue;
          return (x < y ? -1 : 1) * (s.asc ? 1 : -1);
        }
        return 0;
      });
    }
    if (this.cap !== undefined) out = out.slice(0, this.cap);
    return { data: out, error: null };
  }

  then<T1, T2>(ok?: (v: ReturnType<Query["run"]>) => T1 | PromiseLike<T1>, no?: (e: unknown) => T2 | PromiseLike<T2>) {
    return Promise.resolve(this.run()).then(ok, no);
  }
}

class FakeDb {
  failInsert = "";
  failUpdate = "";
  pickOwner: string | null = null;
  tables: Record<string, Row[]> = {
    crm_accounts: [],
    crm_account_entities: [],
    crm_opportunities: [],
    crm_activities: [],
    crm_users: [
      { id: "u-seller", email: "seller@oboya.com", full_name: "Sam Seller", status: "active", role: "sales_rep" },
      { id: "u-read", email: "viewer@oboya.com", full_name: "Vera Viewer", status: "active", role: "read_only" },
      { id: "u-owner", email: "owner@oboya.com", full_name: "Olga Owner", status: "active", role: "sales_rep" },
    ],
    crm_roles: [{ id: "sales_rep", can_write: true }, { id: "read_only", can_write: false }],
    crm_entities: [
      { id: ENTITY_INTL, name: "Oboya Horticulture", country_code: null, default_currency: "USD", active: true, sort_order: 10 },
      { id: ENTITY_BR, name: "Oboya Horticultura", country_code: "BR", default_currency: "BRL", active: true, sort_order: 20 },
    ],
    crm_pipelines: [{ id: "p1", is_default: true, active: true, sort_order: 10 }],
    crm_pipeline_stages: [
      { id: "s-lost", pipeline_id: "p1", label: "Closed lost", probability: 0, sort_order: 90, kind: "lost", active: true },
      { id: "s2", pipeline_id: "p1", label: "Qualification", probability: 20, sort_order: 20, kind: "open", active: true },
      { id: "s1", pipeline_id: "p1", label: "Prospecting", probability: 10, sort_order: 10, kind: "open", active: true },
    ],
  };
  from(table: string) { return new Query(this, table); }
  rpc(name: string, args: Record<string, unknown>) {
    if (name === "crm_atlas_pick_owner") return Promise.resolve({ data: this.pickOwner, error: null });
    if (name === "crm_atlas_similar_accounts") {
      const data = this.tables.crm_accounts
        .filter((a) => !a.deleted_at && a.country_code === args.p_country)
        .map((a) => ({ id: a.id, score: similarity(String(a.name), String(args.p_name)) }))
        .filter((s) => s.score >= Number(args.p_min));
      return Promise.resolve({ data, error: null });
    }
    throw new Error(`unexpected rpc ${name}`);
  }
}

const site = "https://crm.example.com";
const asDb = (d: FakeDb) => d as unknown as SupabaseClient;
const send = (d: FakeDb, over: Record<string, unknown> = {}, country = "ZA") =>
  sendCompany(asDb(d), country, { ...validSend, ...over, company: { ...validSend.company, ...(over.company as object | undefined) }, confirmSimilar: Boolean(over.confirmSimilar) } as never, site);

describe("atlas send", () => {
  it("creates the account and an opportunity in the first open stage, owned by the Atlas user", async () => {
    const db = new FakeDb();
    const r = await send(db);
    expect(r.status).toBe(201);
    expect(db.tables.crm_accounts).toHaveLength(1);
    expect(db.tables.crm_accounts[0]).toMatchObject({
      name: "Green Nursery (Pty) Ltd", type: "prospect", country_code: "ZA", tax_id: "2015 123456 07", billing_city: "Stellenbosch",
      external_ref: "atlas:ZA:1001", owner_id: "u-seller", created_by: "u-seller",
    });
    expect(db.tables.crm_opportunities[0]).toMatchObject({
      stage_id: "s1", pipeline_id: "p1", lead_source: "atlas", currency: "USD", entity_id: ENTITY_INTL, owner_id: "u-seller", external_ref: "atlas:ZA:1001",
    });
    expect(r.status === 201 && r.body).toMatchObject({ ownerName: "Sam Seller", stage: { label: "Prospecting", kind: "open" } });
  });

  it("is idempotent: the same Atlas reference answers 200 and creates nothing", async () => {
    const db = new FakeDb();
    await send(db);
    const again = await send(db);
    expect(again.status).toBe(200);
    expect(again.status === 200 && again.body.replayed).toBe(true);
    expect(db.tables.crm_accounts).toHaveLength(1);
    expect(db.tables.crm_opportunities).toHaveLength(1);
  });

  it("blocks a company whose registration number is already in the CRM, however it is written, and says who has it", async () => {
    const db = new FakeDb();
    await send(db);
    db.tables.crm_opportunities[0].owner_id = "u-owner";
    const r = await send(db, { atlasRef: "atlas:ZA:2002", company: { registration: "201512345607", name: "Another spelling" } });
    expect(r.status).toBe(409);
    expect(r.status === 409 && r.body.error).toBe("exists");
    expect(r.status === 409 && r.body.matches[0]).toMatchObject({ match: "exact", ownerName: "Olga Owner", stage: { label: "Prospecting" } });
    expect(db.tables.crm_accounts).toHaveLength(1);
  });

  it("only warns about a similar name in the same city, and sends when the seller confirms", async () => {
    const db = new FakeDb();
    await send(db);
    const dup = { atlasRef: "atlas:ZA:3003", company: { name: "Green Nursery", registration: "", city: "Stellenbosch" } };
    const first = await send(db, dup);
    expect(first.status).toBe(409);
    expect(first.status === 409 && first.body.error).toBe("similar");
    expect(first.status === 409 && first.body.matches[0].match).toBe("similar");
    const confirmed = await send(db, { ...dup, confirmSimilar: true });
    expect(confirmed.status).toBe(201);
    expect(db.tables.crm_accounts).toHaveLength(2);
  });

  it("does not call a same-named company in another city a duplicate", async () => {
    const db = new FakeDb();
    await send(db);
    const r = await send(db, { atlasRef: "atlas:ZA:4004", company: { name: "Green Nursery", registration: "", city: "Durban" } });
    expect(r.status).toBe(201);
  });

  it("falls back to the assignment rules when the Atlas user is not a CRM user who can write, and 422 when no rule gives an owner", async () => {
    const db = new FakeDb();
    db.pickOwner = "u-owner";
    const viewer = await send(db, { userEmail: "viewer@oboya.com" });
    expect(viewer.status).toBe(201);
    expect(db.tables.crm_accounts[0].owner_id).toBe("u-owner");

    const db2 = new FakeDb();
    const nobody = await send(db2, { userEmail: "stranger@elsewhere.com" });
    expect(nobody).toEqual({ status: 422, body: { error: "no_owner" } });
    expect(db2.tables.crm_accounts).toHaveLength(0);
  });

  it("keeps the countries apart: another country's reference or entity is refused", async () => {
    const db = new FakeDb();
    expect((await send(db, { atlasRef: "atlas:BR:55" })).status).toBe(400);
    const wrongEntity = await send(db, { entityId: ENTITY_BR });
    expect(wrongEntity).toEqual({ status: 400, body: { error: "entity_country_mismatch" } });
    expect((await send(db, { entityId: "00000000-0000-4000-8000-0000000009ff" })).status).toBe(400);
    expect(db.tables.crm_accounts).toHaveLength(0);
  });

  it("does not leave an account without its opportunity", async () => {
    const db = new FakeDb();
    db.failInsert = "crm_opportunities";
    await expect(send(db)).rejects.toBeTruthy();
    expect(db.tables.crm_accounts[0]).toMatchObject({ external_ref: null });
    expect(db.tables.crm_accounts[0].deleted_at).toBeTruthy();
  });

  it("links the entity as the primary entity of the new account", async () => {
    const db = new FakeDb();
    await send(db);
    expect(db.tables.crm_account_entities).toEqual([
      expect.objectContaining({ account_id: db.tables.crm_accounts[0].id, entity_id: ENTITY_INTL, is_primary: true, created_by: "u-seller" }),
    ]);
  });

  it("reports a failed rollback instead of hiding it", async () => {
    const db = new FakeDb();
    db.failInsert = "crm_opportunities";
    db.failUpdate = "crm_accounts";
    await expect(send(db)).rejects.toThrow(/update boom/);
  });

  it("finishes an account that was left without its opportunity instead of replaying an empty answer", async () => {
    const db = new FakeDb();
    db.failInsert = "crm_opportunities";
    db.failUpdate = "crm_accounts"; // the rollback fails too: an orphan account stays behind
    await expect(send(db)).rejects.toBeTruthy();
    db.failInsert = "";
    db.failUpdate = "";
    const r = await send(db);
    expect(r.status).toBe(200);
    expect(db.tables.crm_accounts).toHaveLength(1);
    expect(db.tables.crm_opportunities).toHaveLength(1);
    expect(r.status === 200 && r.body.opportunityId).toBeTruthy();
  });

  it("lets go of the reference held by an opportunity of a deleted account, so the company can be sent again", async () => {
    const db = new FakeDb();
    await send(db);
    db.tables.crm_accounts[0].deleted_at = "2026-12-02T00:00:00Z"; // deleted in the CRM; its opportunity keeps the reference
    const r = await send(db);
    expect(r.status).toBe(201);
    expect(db.tables.crm_opportunities.filter((o) => !o.deleted_at)).toHaveLength(1);
    expect(db.tables.crm_opportunities[0].external_ref).toBeNull();
  });

  it("refuses a seller that is only known by a wildcard e-mail", async () => {
    const db = new FakeDb();
    const r = await send(db, { userEmail: "%@oboya.com" });
    expect(r).toEqual({ status: 422, body: { error: "no_owner" } });
  });

  it("treats a short name that matches a longer one once legal words are dropped as the same company", async () => {
    const db = new FakeDb();
    await send(db, { company: { name: "Flores (Pty) Ltd", registration: "", city: "" } });
    const r = await send(db, { atlasRef: "atlas:ZA:5005", company: { name: "Flores", registration: "", city: "" } });
    expect(r.status).toBe(409);
    expect(r.status === 409 && r.body.error).toBe("similar");
  });
});

describe("atlas lookup, entities and sync page", () => {
  it("lookup finds an exact match by registration number and by Atlas reference", async () => {
    const db = new FakeDb();
    await send(db);
    const byReg = await lookup(asDb(db), "ZA", { atlasRef: "atlas:ZA:9", company: { name: "Whatever", registration: "2015/123456/07" } }, site);
    expect(byReg.matches[0]).toMatchObject({ match: "exact", stage: { label: "Prospecting" }, url: `${site}/accounts/${db.tables.crm_accounts[0].id}` });
    const byRef = await lookup(asDb(db), "ZA", { atlasRef: "atlas:ZA:1001", company: { name: "Whatever" } }, site);
    expect(byRef.matches).toHaveLength(1);
    const none = await lookup(asDb(db), "ZA", { atlasRef: "atlas:ZA:77", company: { name: "Nobody Ltd", registration: "1999/000001/07" } }, site);
    expect(none.matches).toHaveLength(0);
  });

  it("does not look up a reference of another country, and never sees another country's accounts", async () => {
    const db = new FakeDb();
    await send(db);
    expect((await lookup(asDb(db), "ZA", { atlasRef: "atlas:BR:1001", company: { name: "Green Nursery (Pty) Ltd", registration: "2015 123456 07" } }, site)).matches).toHaveLength(0);
    expect((await lookup(asDb(db), "BR", { atlasRef: "atlas:BR:1", company: { name: "Green Nursery (Pty) Ltd", registration: "2015 123456 07" } }, site)).matches).toHaveLength(0);
  });

  it("offers an entity tied to a country only to that country", async () => {
    const db = new FakeDb();
    expect((await listEntities(asDb(db), "ZA")).map((e) => e.name)).toEqual(["Oboya Horticulture"]);
    expect((await listEntities(asDb(db), "BR")).map((e) => e.name)).toEqual(["Oboya Horticulture", "Oboya Horticultura"]);
  });

  it("pages the accounts of one country only, with the status Atlas shows", async () => {
    const db = new FakeDb();
    await send(db);
    db.tables.crm_accounts.push({ id: "br-1", name: "Empresa BR", country_code: "BR", owner_id: "u-owner", deleted_at: null, tax_id: "11222333000181" });
    db.tables.crm_accounts.push({ id: "za-gone", name: "Deleted", country_code: "ZA", owner_id: "u-owner", deleted_at: "2026-12-01T00:00:00Z" });
    db.tables.crm_activities.push({ what_id: db.tables.crm_accounts[0].id, created_at: "2026-12-06T09:00:00Z", completed_at: null, deleted_at: null });
    const page = await accountsPage(asDb(db), "ZA", undefined, 200, site);
    expect(page.accounts).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    expect(page.accounts[0]).toMatchObject({ taxId: "2015 123456 07", externalRef: "atlas:ZA:1001", city: "Stellenbosch", ownerName: "Sam Seller", lastActivityAt: "2026-12-07T00:00:00Z" });

    db.tables.crm_accounts.push({ id: "za-2", name: "Second", country_code: "ZA", owner_id: "u-owner", deleted_at: null });
    const first = await accountsPage(asDb(db), "ZA", undefined, 1, site);
    expect(first.nextCursor).toBeTruthy();
    const second = await accountsPage(asDb(db), "ZA", first.nextCursor ?? undefined, 1, site);
    expect(second.accounts.map((a) => a.accountId)).not.toContain(first.accounts[0].accountId);
  });
});
