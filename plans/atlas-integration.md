# Oboya Atlas integration

- status: in-progress
- requested: 2026-12-08 · by: Oboya (commercial)

## Goal
Oboya Atlas (one installation per country) sends a company to the CRM pipeline from its profile and shows that company's CRM status (stage, owner, last
activity, link), so sellers do not approach the same company twice. A company is the same when it has the same registration number in the same country
(blocks the send) or a close name in the same city (warns). Each country's Atlas can only touch its own country's accounts.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 1 | Migration: `atlas` lead source, `tax_id_norm`, unique Atlas ref on opportunities, similar-name and owner RPCs | builder-crm-data | `supabase/migrations/20261207000000_crm_atlas_integration.sql` | no |
| 2 | Pure logic: normalisation, matching rules, status, zod schemas, per-country HMAC | builder-crm-data | `src/lib/crm/atlas/{normalize,status,schema,signature}.ts` | no |
| 3 | Database logic with an injected client: matches, send, sync page, entities | builder-crm-data | `src/lib/crm/atlas/service.ts` | no |
| 4 | Signed routes `entities`, `accounts`, `lookup`, `send` | builder-crm-data | `src/app/api/inbound/atlas/**` | no |
| 5 | Tests and contract doc | builder-crm-data | `src/lib/crm/atlas/__tests__`, `docs/ATLAS-INTEGRATION.md`, `.env.example` | no |

## i18n
none (no CRM screen changes; the `atlas` lead source label is data, in the migration).

## Acceptance criteria
- [x] A send creates the account and an opportunity in the first open stage, owned by the Atlas user (or by the assignment rules), and is idempotent.
- [x] The same registration number (any punctuation) blocks; a close name in the same city warns and needs `confirmSimilar`.
- [x] A country's secret cannot sign for another country; another country's reference or entity is refused.
- [x] lint + test + build pass (see the report)
- [ ] The migration is applied to the test project and `send` / `accounts` are exercised once (no local Postgres here).

## Risks / notes
- The service-role client is used under `src/app/api/inbound/**` only (AGENTS.md rule 7); `src/lib/crm/atlas/*` receives the client as an argument.
- `crm_atlas_pick_owner` relies on the Setup assignment rules; with no rule the answer is `422 no_owner`.
- `accounts` exposes owner name, stage and last activity across RLS by design (documented under Privacy).
- security-reviewer is required by AGENTS.md for `src/app/api/inbound/**` and `supabase/**`: not run in this session.