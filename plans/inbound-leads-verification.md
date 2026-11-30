# Inbound leads: Phase 1, verify that leads are received

- status: done (2026-11-30) · lint, i18n:check, test, build, test:rls green
- requested: 2026-11-30 · by: orchestrator (website→CRM integration)

## Goal
Confirm that the CRM receives website contact and RFQ submissions as Contract A describes, and fix only what is broken or missing. Contract A is fixed: `POST /api/inbound/leads`, JSON ≤64 KB, `X-Oboya-Signature: t=<unix s>,v1=<hex HMAC-SHA256(INBOUND_LEADS_SECRET, t + "." + rawBody)>` over the exact bytes, 300 s tolerance, `Idempotency-Key` = website submission id, responses 201/200/400/401/413/500/503. Where this plan and `docs/INBOUND-LEADS.md` disagree, the doc wins. Do not rewrite the endpoint. The remaining work is route-level tests against a live project, byte-exact signing in the helper script, and a Backfill section in the doc.

### Verified, no change needed
- Route: `src/app/api/inbound/leads/route.ts`. It returns 503 when the secret or service role is missing (:201-204). It caps the body at 64 KB and returns 413, checking both the declared and the streamed size (:30-48, :210). It verifies the HMAC over the raw bytes before decoding (:214-215), then does a strict UTF-8 decode and returns 400 on failure (:217-218). Schema errors return 400 with issues (:228). A bad `Idempotency-Key` returns 400 (:232-234). Before processing, it looks up replays on the lead external_ref, then the activity external_ref, then `meta.idempotencyKey`, and skips soft-deleted parents (:74-115). Dedupe adds a note to an open lead, or to the contact of a converted lead (:136-178). New leads are inserted without `owner_id` (:180-197). Database errors return 500 (:249-252).
- Signature: `src/lib/crm/inbound/signature.ts`. It hashes `t + "."` followed by the raw bytes (:29-32), allows 300 s (:5, :78), compares in constant time and accepts any one of several `v1` values (:61-85). The limit is 64 KB (:6).
- Schema and mapping: `src/lib/crm/inbound/schema.ts:142-157` returns issues as `{ path, code }` only. `src/lib/crm/inbound/map.ts:69,85` derives the keys and validates the header.
- Proxy: `src/proxy.ts:17` excludes every `/api` path from the matcher. All `/api/crm/**` routes call `crmGuard`, directly or through `src/lib/crm/objects/route-helpers.ts` / `src/lib/crm/reports/route.ts`. `/api/auth/casdoor/*` are auth flows.
- Picklist: `website_contact` and `website_rfq` are seeded in `supabase/migrations/20261116000200_crm_picklists.sql:32-33`.
- Owner: the BEFORE INSERT trigger `trg_crm_leads_assign_owner` runs `crm_lead_assign_owner()` (`supabase/migrations/20261128000000_crm_automation.sql:1138-1199`). It applies the rules, then `crm_assign_fallback_owner()` (:870), and sends `lead_assigned` notifications (:1164-1169). Covered by PGlite in `src/lib/crm/server/__tests__/automation-engine.test.ts` and live in `tests/rls/automation.test.ts:213`.
- Unit tests: `src/lib/crm/inbound/__tests__/inbound.test.ts` covers the signature, schema, mapping and keys. **Missing:** route-level tests (task 1).

### Found (task 2)
`scripts/inbound-sign.mjs:22-24` reads the file as a UTF-8 string and HMACs the re-encoded string. Invalid UTF-8 bytes become U+FFFD, so the signature no longer matches the bytes that `curl --data-binary @file` sends.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 1 | Route-level live tests, see spec below | builder-crm-data | `tests/rls/inbound.test.ts` (new) | no (sequential) |
| 2 | Sign the exact file bytes: `readFileSync(file)` (Buffer), then `createHmac(...).update(\`${t}.\`, "utf8").update(buffer)`. Keep the usage, output and messages unchanged. | builder-crm-data | `scripts/inbound-sign.mjs` | no |
| 3 | Add a "Backfill" section to the docs, see spec below. Leave "Website integration" unchanged; it matches Contract A. | builder-crm-data | `docs/INBOUND-LEADS.md` | no |

### Task 1 spec: `tests/rls/inbound.test.ts`
- Harness: run with `npm run test:rls` (`vitest.rls.config.ts` aliases `server-only`). Use `ctx()` from `tests/rls/context.ts` and `testEnv()` from `tests/support/env.ts`. Use the service client only for setup and asserts.
- Env, in `beforeAll`: save the current values, then set `INBOUND_LEADS_SECRET` to a test value. Point the route at the harness project by setting `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` from `testEnv()`, because `RLS_TEST_*` may name a different project than `.env.local`. Restore all four values in `afterAll`.
- Import `POST` from `@/app/api/inbound/leads/route`. Use a helper to build a `Request` from a byte body with `signatureHeader(secret, bytes, t?)` from `@/lib/crm/inbound/signature`, plus an optional `Idempotency-Key`.
- Unique data per run: emails `inbound-${run}-<case>@example.com`, keys `rls-test:${run}:<case>`, quote `referenceId` `RLS-${run}-<n>`. Do not read or modify the demo fixtures.
- Cases:
  1. Contact request → 201 `{ leadId }`. The row has `owner_id` not null, `source = 'website_contact'`, `status = 'new'` and `external_ref = 'idem:<key>'`. A quote request → 201 with `source = 'website_rfq'` and `external_ref = 'rfq:<referenceId>'`.
  2. Replay with the same key and a fresh signature → 200 `{ leadId: same, replayed: true }`. The lead count for the email and the activity count for the lead are unchanged.
  3. Quote replay: same `referenceId`, no header → 200 `replayed: true`, no new rows.
  4. Dedupe on an open lead: same email, new key → 200 `{ leadId, deduplicated: true }`. One `note` activity exists on the lead with `external_ref = 'idem:<newKey>'` and `meta.idempotencyKey = 'idem:<newKey>'`. The lead fields are not overwritten.
  5. Dedupe on a converted lead: create a lead through the route, then call `as("admin").rpc("crm_convert_lead", { p_lead_id, p_create_opportunity: false })` (the RPC needs `auth.uid()`, see `20261116000600_crm_functions.sql:217`) and record the returned account and contact ids. Post with the same email and a new key → 200 `{ contactId, deduplicated: true }`. The note has `what_object = 'contact'` and `who_contact_id` = the contact.
  6. Invalid contact (for example, missing `message` and a bad `countryCode`) and invalid quote (for example, `items: []`) → 400 `"Invalid payload"`. Every issue has exactly the keys `{path, code}`. The serialized response contains none of the submitted sentinel values (email, names).
  7. 401 for a wrong secret, and 401 for an expired request (`t = now − 301`). No lead exists for that email.
  8. 413 for a body of 64 KB + 1 bytes.
- `afterAll`, using the service role and hard deletes: run in this order. Delete notifications by `record_id` in (lead ids), activities by `what_id` in (lead, contact and account ids), and leads. Then delete the contacts and accounts created by the conversion. Last, delete `crm_audit_logs` by `record_id` for every id. Track every id created as the test runs, because the external refs (`idem:…`, `rfq:…`) do not match the global teardown's `rls-test:<run>:%` pattern.

### Task 3 spec: "Backfill" section (insert after "Idempotency")
- The website re-sends old submissions with `Idempotency-Key` = the submission id. Quotes also keep the same `referenceId`. Each request needs a fresh signature, and the website should send one at a time with backoff on 5xx.
- Re-running is safe. Before writing, the replay lookup checks the live lead `external_ref`, the activity `external_ref` and the activity `meta.idempotencyKey`. On a hit it returns 200 `replayed: true` and writes nothing.
- Caveats, stated precisely:
  - (a) If the submission's lead was soft-deleted, the submission is processed as new, by design.
  - (b) Backfilled leads are created now, with status `new` and `created_at = now()`, so Automation applies to them. That means assignment rules and round-robin, which advances `inbound_rr_cursor`, and `lead_assigned` notifications. It also means first-response SLA escalation once `lead_sla_hours.overdue` passes (default 48 h): an urgent task for the manager and an `sla_escalation` notification, up to 500 leads per run (`20261128000000_crm_automation.sql:1607-1659`). Recommendation: pause the SLA alert rule in /automation → Alerts & SLA during and after a backfill until the backfilled leads have been worked, or accept the escalations.
  - (c) A contact sent without `Idempotency-Key` is not idempotent: a re-send adds another note.

## i18n
New/changed keys in `messages/en/`: none.

## Acceptance criteria
- [ ] `npm run test:rls` passes with `tests/rls/inbound.test.ts` covering all 8 cases above. Cases 1 and 4 also fail if the route is stubbed to always return 201.
- [ ] After the RLS run, no `crm_leads`, `crm_activities`, `crm_contacts`, `crm_accounts`, `crm_notifications` or `crm_audit_logs` row from this run remains. Check by querying the run's emails, keys and refs with the service role. The demo fixture counts are unchanged.
- [ ] `node scripts/inbound-sign.mjs f.json` with a UTF-8 file, including one that starts with a BOM, then the printed curl → 201 or 200. With a file containing an invalid UTF-8 byte → 400 `"Invalid encoding"`, not 401. The usage line and arguments are unchanged.
- [ ] `docs/INBOUND-LEADS.md` has a "Backfill" section covering the re-send rules, replay safety and caveats (a), (b) and (c), including the SLA pause recommendation. The contract sections are otherwise unchanged.
- [ ] No change under `src/app/api/inbound/**`, `src/lib/crm/inbound/**`, `src/proxy.ts` or `supabase/migrations/**`.
- [ ] `npm run lint`, `npm run i18n:check`, `npm test`, `npm run build` and `npm run test:rls` pass.

## Risks / notes
- **API route and secrets:** the tests call the public unauthenticated route and set `INBOUND_LEADS_SECRET` and the service role key in `process.env`. Never log or print them, and restore them in `afterAll`. This needs a security-reviewer pass, because the diff is in data-area files (the script plus tests that use the service role, which rule 7 allows in `tests/`).
- **Live side effects:** each 201 advances the round-robin cursor and may send a `lead_assigned` notification to a real demo user, so the tests delete those notifications. Run this only against a test project (`docs/SUPABASE.md`), never production.
- If the tests use their own assignment rule to make the owner deterministic, it must be inactive outside the test or matched on a run-only value. The current plan only asserts `owner_id` not null, so no rule is needed.
- **Accepted:** `Idempotency-Key` is not covered by the HMAC (contract fixed); a party who can replay a signed body within 300 s could pair it with another key.
- The inbound route is not the only session-less surface: cron routes (`CRON_SECRET` bearer) and Casdoor auth flows also run without a session, each self-authenticating; `/api/inbound/leads` is the only HMAC one.
- Out of scope: new payload types, schema or migration changes, and changes to the endpoint or contract.
