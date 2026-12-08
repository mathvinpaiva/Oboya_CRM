import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeName, normalizeRegistration, sameCity, atlasRefCountry } from "./normalize";
import {
  buildStatus,
  latestTimestamp,
  type AtlasStatus,
  type OpportunityRow,
  type StageKind,
} from "./status";
import type { AtlasCompany, SendPayload } from "./schema";

/**
 * Database logic of the Atlas endpoints. The client is injected: the routes under src/app/api/inbound/atlas pass the
 * service-role client (allowed there by AGENTS.md rule 7), the tests pass a fake. Nothing here imports the admin client.
 */

type Db = SupabaseClient;

export type AccountRow = {
  id: string;
  name: string;
  owner_id: string | null;
  tax_id?: string | null;
  billing_city?: string | null;
  billing_state?: string | null;
  external_ref?: string | null;
  country_code?: string | null;
  updated_at?: string;
};

const ACCOUNT_COLS = "id, name, owner_id, tax_id, billing_city, billing_state, external_ref, country_code, updated_at";

/** Escapes LIKE wildcards so ilike behaves as a case-insensitive equality. */
export const likeExact = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

function must<T>(r: { data: T | null; error: { message?: string } | null }, what: string): T {
  if (r.error) throw Object.assign(new Error(`${what}: ${r.error.message ?? "failed"}`), r.error);
  return (r.data ?? ([] as unknown)) as T;
}

type StageRel = { label: string; kind: StageKind } | { label: string; kind: StageKind }[] | null;
const oneStage = (s: StageRel): { label: string; kind: StageKind } | null => (Array.isArray(s) ? (s[0] ?? null) : s);

// --------------------------------------------------------------------------------------------------------------------
// Status of accounts: stage, owner, last activity
// --------------------------------------------------------------------------------------------------------------------

export async function statusesFor(
  db: Db,
  accounts: AccountRow[],
  siteUrl: string,
  matches: Map<string, { match: "exact" | "similar"; score?: number }>
): Promise<AtlasStatus[]> {
  if (accounts.length === 0) return [];
  const accountIds = accounts.map((a) => a.id);

  const oppRows = must(
    await db
      .from("crm_opportunities")
      .select("id, account_id, owner_id, updated_at, stage:crm_pipeline_stages(label, kind)")
      .in("account_id", accountIds)
      .is("deleted_at", null),
    "opportunities"
  ) as unknown as (Omit<OpportunityRow, "stage"> & { stage: StageRel })[];
  const oppsByAccount = new Map<string, OpportunityRow[]>();
  for (const o of oppRows) {
    const row: OpportunityRow = { ...o, stage: oneStage(o.stage) };
    oppsByAccount.set(o.account_id, [...(oppsByAccount.get(o.account_id) ?? []), row]);
  }

  const ownerIds = [...new Set([...accounts.map((a) => a.owner_id), ...oppRows.map((o) => o.owner_id)].filter((x): x is string => !!x))];
  const ownerNames = new Map<string, string>();
  if (ownerIds.length > 0) {
    const users = must(await db.from("crm_users").select("id, full_name").in("id", ownerIds), "users") as { id: string; full_name: string }[];
    for (const u of users) ownerNames.set(u.id, u.full_name);
  }

  // last activity of the account or of any of its opportunities
  const whatIds = [...accountIds, ...oppRows.map((o) => o.id)];
  const acts = must(
    await db
      .from("crm_activities")
      .select("what_id, created_at, completed_at")
      .in("what_id", whatIds)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1000),
    "activities"
  ) as { what_id: string; created_at: string; completed_at: string | null }[];
  const oppAccount = new Map(oppRows.map((o) => [o.id, o.account_id]));
  const lastByAccount = new Map<string, string | null>();
  for (const a of acts) {
    const acc = oppAccount.get(a.what_id) ?? a.what_id;
    lastByAccount.set(acc, latestTimestamp([lastByAccount.get(acc), a.completed_at, a.created_at]));
  }

  return accounts.map((a) => {
    const m = matches.get(a.id) ?? { match: "exact" as const };
    const opps = oppsByAccount.get(a.id) ?? [];
    return buildStatus({
      match: m.match,
      account: a,
      opportunities: opps,
      ownerNames,
      lastActivityAt: latestTimestamp([lastByAccount.get(a.id), ...opps.map((o) => o.updated_at)]),
      siteUrl,
      score: m.score,
    });
  });
}

// --------------------------------------------------------------------------------------------------------------------
// Matching
// --------------------------------------------------------------------------------------------------------------------

export type Found = { exact: AccountRow[]; similar: { account: AccountRow; score: number }[] };

export async function findMatches(
  db: Db,
  country: string,
  atlasRef: string,
  company: { name: string; registration?: string; city?: string }
): Promise<Found> {
  const exact = new Map<string, AccountRow>();

  const byRef = must(await db.from("crm_accounts").select(ACCOUNT_COLS).eq("external_ref", atlasRef).is("deleted_at", null), "accounts by ref") as AccountRow[];
  for (const a of byRef) exact.set(a.id, a);

  const reg = normalizeRegistration(company.registration);
  if (reg.length >= 5) {
    const byReg = must(
      await db.from("crm_accounts").select(ACCOUNT_COLS).eq("country_code", country).eq("tax_id_norm", reg).is("deleted_at", null),
      "accounts by registration"
    ) as AccountRow[];
    for (const a of byReg) exact.set(a.id, a);
  }

  const similar: Found["similar"] = [];
  const near = must(await db.rpc("crm_atlas_similar_accounts", { p_country: country, p_name: company.name, p_min: 0.5 }), "similar accounts") as {
    id: string;
    score: number;
  }[];
  const candidateIds = near.map((n) => n.id).filter((id) => !exact.has(id));
  if (candidateIds.length > 0) {
    const rows = must(await db.from("crm_accounts").select(ACCOUNT_COLS).in("id", candidateIds).is("deleted_at", null), "similar accounts rows") as AccountRow[];
    const score = new Map(near.map((n) => [n.id, n.score]));
    const wanted = normalizeName(company.name);
    for (const a of rows) {
      const s = score.get(a.id) ?? 0;
      const sameName = normalizeName(a.name) === wanted;
      if (!(sameName || s >= 0.8)) continue; // 0.5-0.8 only counts when the names agree once legal suffixes are dropped
      if (sameCity(a.billing_city, company.city) === false) continue; // another city: another branch
      similar.push({ account: a, score: sameName ? Math.max(s, 0.9) : s });
    }
    similar.sort((x, y) => y.score - x.score);
  }
  return { exact: [...exact.values()], similar };
}

/** What `lookup` needs; the parsed payload fits it, and callers may leave the optional fields out. */
export type LookupInput = { atlasRef: string; company: { name: string; registration?: string; city?: string } };

export async function lookup(db: Db, country: string, payload: LookupInput, siteUrl: string): Promise<{ matches: AtlasStatus[] }> {
  const found = await findMatches(db, country, payload.atlasRef, payload.company);
  const map = new Map<string, { match: "exact" | "similar"; score?: number }>();
  for (const a of found.exact) map.set(a.id, { match: "exact" });
  for (const s of found.similar) map.set(s.account.id, { match: "similar", score: s.score });
  const rows = [...found.exact, ...found.similar.map((s) => s.account)];
  return { matches: await statusesFor(db, rows, siteUrl, map) };
}

// --------------------------------------------------------------------------------------------------------------------
// Entities and the sync page
// --------------------------------------------------------------------------------------------------------------------

export async function listEntities(db: Db, country: string) {
  const rows = must(
    await db.from("crm_entities").select("id, name, country_code, default_currency").eq("active", true).order("sort_order"),
    "entities"
  ) as { id: string; name: string; country_code: string | null; default_currency: string }[];
  // an entity tied to a country is offered only to that country's Atlas
  return rows.filter((e) => !e.country_code || e.country_code === country);
}

export type AccountItem = AtlasStatus & { taxId: string | null; externalRef: string | null; city: string | null; state: string | null };

/** One page of the accounts of a country (keyset on id), with the status Atlas shows. */
export async function accountsPage(db: Db, country: string, cursor: string | undefined, limit: number, siteUrl: string) {
  let q = db.from("crm_accounts").select(ACCOUNT_COLS).eq("country_code", country).is("deleted_at", null).order("id").limit(limit + 1);
  if (cursor) q = q.gt("id", cursor);
  const rows = must(await q, "accounts") as AccountRow[];
  const page = rows.slice(0, limit);
  const next = rows.length > limit ? page[page.length - 1].id : null;
  const statuses = await statusesFor(db, page, siteUrl, new Map());
  const byId = new Map(page.map((a) => [a.id, a]));
  const accounts: AccountItem[] = statuses.map((s) => {
    const a = byId.get(s.accountId)!;
    return { ...s, taxId: a.tax_id ?? null, externalRef: a.external_ref ?? null, city: a.billing_city ?? null, state: a.billing_state ?? null };
  });
  return { accounts, nextCursor: next };
}

// --------------------------------------------------------------------------------------------------------------------
// Send
// --------------------------------------------------------------------------------------------------------------------

export type SendResult =
  | { status: 200 | 201; body: { accountId: string; opportunityId: string | null; url: string; ownerName: string | null; stage: AtlasStatus["stage"]; replayed?: true } }
  | { status: 409; body: { error: "exists" | "similar"; matches: AtlasStatus[] } }
  | { status: 400; body: { error: string } }
  | { status: 422; body: { error: "no_owner" } };

const isUnique = (e: { code?: string } | null) => e?.code === "23505";

async function resolveOwner(db: Db, email: string, country: string, entityId: string): Promise<string | null> {
  const users = must(
    await db.from("crm_users").select("id, status, role:crm_roles(can_write)").ilike("email", likeExact(email)).limit(1),
    "user"
  ) as unknown as { id: string; status: string; role: { can_write: boolean } | { can_write: boolean }[] | null }[];
  const u = users[0];
  const role = Array.isArray(u?.role) ? u.role[0] : u?.role;
  if (u && u.status === "active" && role?.can_write) return u.id;
  const picked = await db.rpc("crm_atlas_pick_owner", { p_country: country, p_entity: entityId });
  if (picked.error) throw picked.error;
  return (picked.data as string | null) ?? null;
}

function describe(country: string, c: AtlasCompany): string {
  const parts = [`Sent from Oboya Atlas (${country})`];
  if (c.lens) parts.push(`Lens: ${c.lens}`);
  if (c.segment) parts.push(`Segment: ${c.segment}`);
  if (c.activityCode) parts.push(`Activity: ${c.activityCode}${c.activityName ? ` ${c.activityName}` : ""}`);
  if (c.fit !== undefined) parts.push(`Fit: ${c.fit}/100`);
  if (c.tradeName && c.tradeName !== c.name) parts.push(`Trade name: ${c.tradeName}`);
  if (c.atlasUrl) parts.push(c.atlasUrl);
  return parts.join(" · ").slice(0, 2000);
}

export async function sendCompany(db: Db, country: string, payload: SendPayload, siteUrl: string, attempt = 0): Promise<SendResult> {
  // one Atlas installation, one country: the reference must be of the country that signed the request
  if (atlasRefCountry(payload.atlasRef) !== country) return { status: 400, body: { error: "country_mismatch" } };

  const entityRows = must(
    await db.from("crm_entities").select("id, country_code, default_currency").eq("id", payload.entityId).eq("active", true).limit(1),
    "entity"
  ) as { id: string; country_code: string | null; default_currency: string }[];
  const entity = entityRows[0];
  if (!entity) return { status: 400, body: { error: "unknown_entity" } };
  if (entity.country_code && entity.country_code !== country) return { status: 400, body: { error: "entity_country_mismatch" } };

  const c = payload.company;
  const found = await findMatches(db, country, payload.atlasRef, { name: c.name, registration: c.registration, city: c.city });

  const mine = found.exact.find((a) => a.external_ref === payload.atlasRef);
  if (mine) {
    const [status] = await statusesFor(db, [mine], siteUrl, new Map());
    return { status: 200, body: { accountId: mine.id, opportunityId: status.opportunityId, url: status.url, ownerName: status.ownerName, stage: status.stage, replayed: true } };
  }
  if (found.exact.length > 0) {
    const matches = await statusesFor(db, found.exact, siteUrl, new Map(found.exact.map((a) => [a.id, { match: "exact" as const }])));
    return { status: 409, body: { error: "exists", matches } };
  }
  if (found.similar.length > 0 && !payload.confirmSimilar) {
    const matches = await statusesFor(
      db,
      found.similar.map((s) => s.account),
      siteUrl,
      new Map(found.similar.map((s) => [s.account.id, { match: "similar" as const, score: s.score }]))
    );
    return { status: 409, body: { error: "similar", matches } };
  }

  const ownerId = await resolveOwner(db, payload.userEmail, country, entity.id);
  if (!ownerId) return { status: 422, body: { error: "no_owner" } };

  const pipe = must(
    await db.from("crm_pipelines").select("id").eq("active", true).order("is_default", { ascending: false }).order("sort_order").limit(1),
    "pipeline"
  ) as { id: string }[];
  if (!pipe[0]) return { status: 400, body: { error: "no_pipeline" } };
  const stages = must(
    await db.from("crm_pipeline_stages").select("id, label, probability, kind").eq("pipeline_id", pipe[0].id).eq("active", true).eq("kind", "open").order("sort_order").limit(1),
    "stage"
  ) as { id: string; label: string; probability: number; kind: StageKind }[];
  const stage = stages[0];
  if (!stage) return { status: 400, body: { error: "no_stage" } };

  const description = describe(country, c);
  const account = await db
    .from("crm_accounts")
    .insert({
      name: c.name,
      type: "prospect",
      country_code: country,
      website: c.website ?? null,
      phone: c.phone ?? null,
      email: c.email ?? null,
      tax_id: c.registration ?? null,
      billing_street: c.street ?? null,
      billing_city: c.city ?? null,
      billing_state: c.state ?? null,
      billing_postal_code: c.postalCode ?? null,
      billing_country_code: country,
      description,
      external_ref: payload.atlasRef,
      owner_id: ownerId,
      created_by: ownerId,
      updated_by: ownerId,
    })
    .select("id")
    .single();
  if (isUnique(account.error) && attempt === 0) return sendCompany(db, country, payload, siteUrl, attempt + 1); // lost a race: resolves to the winner
  if (account.error) throw account.error;

  const opp = await db
    .from("crm_opportunities")
    .insert({
      name: `${c.name} — Atlas`.slice(0, 200),
      account_id: account.data.id,
      pipeline_id: pipe[0].id,
      stage_id: stage.id,
      currency: entity.default_currency,
      entity_id: entity.id,
      lead_source: "atlas",
      description,
      external_ref: payload.atlasRef,
      owner_id: ownerId,
      created_by: ownerId,
      updated_by: ownerId,
    })
    .select("id")
    .single();
  if (opp.error) {
    // no account without its opportunity: take the account back (soft delete) and let the caller retry
    await db.from("crm_accounts").update({ deleted_at: new Date().toISOString(), deleted_by: ownerId, external_ref: null }).eq("id", account.data.id);
    if (isUnique(opp.error) && attempt === 0) return sendCompany(db, country, payload, siteUrl, attempt + 1);
    throw opp.error;
  }

  const [status] = await statusesFor(db, [{ id: account.data.id, name: c.name, owner_id: ownerId }], siteUrl, new Map());
  return {
    status: 201,
    body: { accountId: account.data.id, opportunityId: opp.data.id, url: status.url, ownerName: status.ownerName, stage: { label: stage.label, kind: stage.kind } },
  };
}
