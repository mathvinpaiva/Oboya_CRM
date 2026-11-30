// POST /api/inbound/leads at route level against the live test project.
// The route runs in-process with the harness project's env; the service role is
// used only for setup and asserts. Every row created is tracked and hard-deleted
// in afterAll (external refs idem:/rfq: do not match the global teardown pattern).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { testEnv } from "../support/env";
import { as, ctx } from "./context";
import { POST } from "@/app/api/inbound/leads/route";
import { MAX_BODY_BYTES, signatureHeader } from "@/lib/crm/inbound/signature";

const ENV_KEYS = [
  "INBOUND_LEADS_SECRET",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const secret = `rls-${randomBytes(16).toString("hex")}`;

let service: SupabaseClient;
let run: string;
let cursor: unknown;
const ids = { leads: new Set<string>(), contacts: new Set<string>(), accounts: new Set<string>() };

const email = (c: string) => `inbound-${run}-${c}@example.com`;
const key = (c: string) => `rls-test:${run}:${c}`;

function req(
  body: string | Uint8Array,
  opts: { idem?: string; secret?: string; t?: number; signed?: Uint8Array } = {},
) {
  const bytes = new Uint8Array(typeof body === "string" ? Buffer.from(body, "utf8") : body);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-oboya-signature": signatureHeader(opts.secret ?? secret, opts.signed ?? bytes, opts.t),
  };
  if (opts.idem) headers["idempotency-key"] = opts.idem;
  return new Request("http://localhost/api/inbound/leads", { method: "POST", headers, body: bytes });
}

async function send(payload: unknown, opts: Parameters<typeof req>[1] = {}) {
  const res = await POST(req(JSON.stringify(payload), opts));
  const body = (await res.json()) as Record<string, unknown>;
  if (typeof body.leadId === "string") ids.leads.add(body.leadId);
  return { status: res.status, body };
}

const contactPayload = (c: string, extra: Record<string, unknown> = {}) => ({
  type: "contact",
  firstName: "Inbound",
  lastName: `Test ${c}`,
  email: email(c),
  countryCode: "NL",
  subject: "General",
  message: `Hello from ${c}`,
  privacyAccepted: true,
  ...extra,
});

const quotePayload = (c: string, ref: string) => ({
  type: "quote",
  referenceId: ref,
  company: `Inbound Co ${c}`,
  contactName: "Jan Tester",
  email: email(c),
  phone: "+31000000",
  countryCode: "NL",
  currency: "EUR",
  items: [{ sku: "SKU-1", quantity: 2 }],
  privacyAccepted: true,
});

async function count(table: string, col: string, value: string) {
  const { count: n, error } = await service.from(table).select("id", { count: "exact", head: true }).eq(col, value);
  expect(error).toBeNull();
  return n ?? 0;
}

async function leadRow(id: string) {
  const { data, error } = await service.from("crm_leads").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data!;
}

async function notes(whatId: string) {
  const { data, error } = await service.from("crm_activities").select("*").eq("what_id", whatId);
  expect(error).toBeNull();
  return data ?? [];
}

beforeAll(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  const env = testEnv();
  process.env.INBOUND_LEADS_SECRET = secret;
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = env.anonKey;
  process.env.SUPABASE_SERVICE_ROLE_KEY = env.serviceKey;
  service = createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  run = ctx().run;
  const snap = await service.from("crm_settings").select("value").eq("key", "inbound_rr_cursor").single();
  if (snap.error) throw new Error(`snapshot rr cursor: ${snap.error.message}`);
  cursor = snap.data.value;
});

afterAll(async () => {
  const failures: string[] = [];
  const check = (label: string, r: { error: { message: string } | null }) => {
    if (r.error) failures.push(`${label}: ${r.error.message}`);
  };
  try {
    if (service) {
      // Catch rows from a failed run whose ids were not captured.
      const strays = await service.from("crm_leads").select("id").like("email", `inbound-${run}-%`);
      check("select strays", strays);
      for (const l of strays.data ?? []) ids.leads.add(l.id);
      const leads = [...ids.leads];
      if (leads.length) {
        const conv = await service
          .from("crm_leads")
          .select("converted_account_id, converted_contact_id")
          .in("id", leads);
        check("select converted", conv);
        for (const r of conv.data ?? []) {
          if (r.converted_account_id) ids.accounts.add(r.converted_account_id);
          if (r.converted_contact_id) ids.contacts.add(r.converted_contact_id);
        }
      }
      const contacts = [...ids.contacts];
      const accounts = [...ids.accounts];
      const parents = [...leads, ...contacts, ...accounts];
      let activities: string[] = [];
      if (parents.length) {
        const acts = await service.from("crm_activities").select("id").in("what_id", parents);
        check("select activities", acts);
        activities = (acts.data ?? []).map((a) => a.id);
      }
      if (leads.length) check("notifications", await service.from("crm_notifications").delete().in("record_id", leads));
      if (parents.length) check("activities", await service.from("crm_activities").delete().in("what_id", parents));
      if (leads.length) check("leads", await service.from("crm_leads").delete().in("id", leads));
      if (contacts.length) check("contacts", await service.from("crm_contacts").delete().in("id", contacts));
      if (accounts.length) check("accounts", await service.from("crm_accounts").delete().in("id", accounts));
      const audited = [...parents, ...activities];
      if (audited.length) check("audit", await service.from("crm_audit_logs").delete().in("record_id", audited));
      if (cursor !== undefined) {
        check(
          "restore rr cursor",
          await service.from("crm_settings").update({ value: cursor }).eq("key", "inbound_rr_cursor"),
        );
      }
    }
  } finally {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  if (failures.length) throw new Error(`cleanup failed: ${failures.join("; ")}`);
});

describe("POST /api/inbound/leads", () => {
  it("creates leads for contact and quote requests", async () => {
    const k = key("c1");
    const r = await send(contactPayload("c1"), { idem: k });
    expect(r.status).toBe(201);
    const lead = await leadRow(r.body.leadId as string);
    expect(lead.owner_id).not.toBeNull();
    expect(lead.source).toBe("website_contact");
    expect(lead.status).toBe("new");
    expect(lead.external_ref).toBe(`idem:${k}`);

    const ref = `RLS-${run}-1`;
    const q = await send(quotePayload("q1", ref));
    expect(q.status).toBe(201);
    const ql = await leadRow(q.body.leadId as string);
    expect(ql.source).toBe("website_rfq");
    expect(ql.external_ref).toBe(`rfq:${ref}`);
  });

  it("replays the same Idempotency-Key without writing", async () => {
    const k = key("rep");
    const first = await send(contactPayload("rep"), { idem: k });
    expect(first.status).toBe(201);
    const id = first.body.leadId as string;
    const second = await send(contactPayload("rep"), { idem: k });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ leadId: id, replayed: true });
    expect(await count("crm_leads", "email", email("rep"))).toBe(1);
    expect(await notes(id)).toHaveLength(0);
  });

  it("replays a quote by referenceId without a header", async () => {
    const ref = `RLS-${run}-2`;
    const first = await send(quotePayload("q2", ref));
    expect(first.status).toBe(201);
    const again = await send(quotePayload("q2", ref));
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ leadId: first.body.leadId, replayed: true });
    expect(await count("crm_leads", "email", email("q2"))).toBe(1);
    expect(await notes(first.body.leadId as string)).toHaveLength(0);
  });

  it("dedupes on an open lead by adding a note", async () => {
    const first = await send(contactPayload("dd"), { idem: key("dd1") });
    expect(first.status).toBe(201);
    const id = first.body.leadId as string;
    const before = await leadRow(id);
    const k2 = key("dd2");
    const r = await send(contactPayload("dd", { firstName: "Changed", message: "Another message" }), { idem: k2 });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ leadId: id, deduplicated: true });
    const list = await notes(id);
    expect(list).toHaveLength(1);
    expect(list[0].type).toBe("note");
    expect(list[0].external_ref).toBe(`idem:${k2}`);
    expect((list[0].meta as { idempotencyKey: string }).idempotencyKey).toBe(`idem:${k2}`);
    const after = await leadRow(id);
    expect(after.first_name).toBe(before.first_name);
    expect(after.message).toBe(before.message);
  });

  it("dedupes on a converted lead by adding a note to the contact", async () => {
    const first = await send(contactPayload("cv"), { idem: key("cv1") });
    expect(first.status).toBe(201);
    const id = first.body.leadId as string;
    const conv = await as("admin").rpc("crm_convert_lead", { p_lead_id: id, p_create_opportunity: false });
    expect(conv.error).toBeNull();
    const converted = await leadRow(id);
    const contactId = converted.converted_contact_id as string;
    expect(contactId).toBeTruthy();
    ids.contacts.add(contactId);
    if (converted.converted_account_id) ids.accounts.add(converted.converted_account_id);

    const r = await send(contactPayload("cv"), { idem: key("cv2") });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ contactId, deduplicated: true });
    const list = await notes(contactId);
    expect(list).toHaveLength(1);
    expect(list[0].what_object).toBe("contact");
    expect(list[0].who_contact_id).toBe(contactId);
  });

  it("rejects invalid payloads with 400 and no submitted values", async () => {
    const bad = contactPayload("bad1", { countryCode: "ZZZZ" }) as Record<string, unknown>;
    delete bad.message;
    const badQuote = { ...quotePayload("bad2", `RLS-${run}-bad`), items: [] };
    for (const payload of [bad, badQuote]) {
      const r = await send(payload);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("Invalid payload");
      const issues = r.body.issues as Record<string, unknown>[];
      expect(issues.length).toBeGreaterThan(0);
      for (const i of issues) expect(Object.keys(i).sort()).toEqual(["code", "path"]);
      const text = JSON.stringify(r.body);
      for (const s of [email("bad1"), email("bad2"), "Inbound", "Jan Tester", "Inbound Co"]) {
        expect(text).not.toContain(s);
      }
    }
    expect(await count("crm_leads", "email", email("bad1"))).toBe(0);
    expect(await count("crm_leads", "email", email("bad2"))).toBe(0);
  });

  it("returns 401 for a wrong secret and for an expired request", async () => {
    const payload = contactPayload("auth");
    const wrong = await send(payload, { secret: "not-the-secret" });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: "Unauthorized" });
    const expired = await send(payload, { t: Math.floor(Date.now() / 1000) - 301 });
    expect(expired.status).toBe(401);
    expect(expired.body).toEqual({ error: "Unauthorized" });
    // Signed body A, sent body B.
    const a = new Uint8Array(Buffer.from(JSON.stringify(payload)));
    const tampered = await POST(req(JSON.stringify(contactPayload("auth", { message: "tampered" })), { signed: a }));
    expect(tampered.status).toBe(401);
    expect(await count("crm_leads", "email", email("auth"))).toBe(0);
  });

  it("returns 413 above 64 KB", async () => {
    const res = await POST(req(Buffer.alloc(MAX_BODY_BYTES + 1, 0x20)));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Payload too large" });
  });

  it("returns 400 Invalid encoding for a validly signed non-UTF-8 body", async () => {
    const res = await POST(req(Buffer.from([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid encoding" });
  });
});
