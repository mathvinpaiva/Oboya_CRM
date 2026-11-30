# Phase 4 — Products module v1 (read-only, synced from the website catalog)

- status: done (2026-11-30) · migration applied, lint, i18n:check, test, build, test:rls, test:e2e green
- requested: 2026-11-30 · by: Patrick Oliveira

## Goal
Replace the planned `/products` page (`src/app/(crm)/products/page.tsx:1-7`) with a real, read-only Products module. Its rows are a mirror of the website catalog, pulled through Contract B (`../_ref_oboya_website/docs/CRM-CATALOG-API.md`).
- **Sync.** A server-only runner signs requests and pages by `nextCursor`. It zod-validates items and upserts them by website id, using the service role only. The sync is incremental from a saved cursor, with a full sweep at least weekly that retires rows that disappeared. It is resumable, time-boxed and honours 429. It is triggered by a daily Vercel cron and by "Sync now" (super admin by default).
- **Reading.** The list and detail pages read through the user-scoped client, so RLS (`products.view`) decides who sees them.
- **Out of scope:** price books, opportunity line items, quotes, orders, product editing, and writing back to the site.

## Website contract as implemented (verified)
- **Route** (`../_ref_oboya_website/src/app/api/integrations/crm/products/route.ts`):
  - secret checks come first: ≥32 characters, trimmed, and different from `INBOUND_LEADS_SECRET`, otherwise 503 (`:22-27`);
  - the signature is verified over `url.pathname` + `url.search` (`:29-36`);
  - failed signatures return 401, or 429 per IP after 60 failures per minute (`:37-43`);
  - the global limit is 120 requests per minute, in memory per instance (`:45-46`);
  - `limit` and `cursor` are parsed next and return 400 (`:48-53`);
  - a database error returns 500 (`:57`);
  - `maxDuration = 30` (`:9`).
- **Signing** (`../_ref_oboya_website/src/lib/security/signed-request.ts`): `signCatalogRequest(secret, pathAndSearch, t)` builds `t=<t>,v1=<hmac hex of "<t>.GET.<path><search>">` (`:14-17`). The verifier uses a ±300 s window (`:3`, `:28`) and requires a lowercase 64-hex `v1` (`:8`). Its test vector is `secret="s".repeat(32)`, `now=1_800_000_000`, `"/p?limit=10"` (`../_ref_oboya_website/src/lib/security/__tests__/signed-request.test.ts:9-19`).
- **Item** (`../_ref_oboya_website/src/lib/cms/server/products/catalog-export.server.ts:66-102`):
  - `id` is a string (it may not be a uuid);
  - `sku` may be `""`;
  - `status` is a free string with fallback `draft`;
  - `deletedAt` is a string or null, and `updatedAt` is a string (the exact PostgREST strings);
  - `name` and `shortDescription` are `{en,pt-BR,es,zh-CN}` strings, with `""` when missing;
  - `brandId` is a string or null; `categoryId` and `subcategoryId` are strings (`""` when missing);
  - `saleMode` is `stock` or `quote`; `moq` is an integer ≥1;
  - **`prices` is keyed by currency code** (`Partial<Record<CurrencyCode, number>>`, `../_ref_oboya_website/src/lib/shop/types.ts:117`);
  - `enabledCountries` and `availability` are `Record<string, boolean>`;
  - `stockStatus` is a free string with fallback `in_stock`; `stockQuantity` is a number or null; `unlimitedStock` is a boolean;
  - `colorVariants` is `[{id, name:{4 locales}}]`; `tags` is `string[]`; `imageUrl` is an absolute URL or null.
- **Paging:** keyset over `(updated_at,id)` ascending. `nextCursor` is non-null only when more rows exist (`:135-141`). The cursor is base64url, ≤700 characters, `[A-Za-z0-9_-]` (`:30`).

### Divergences (none blocking; not adapted, CRM handles them as noted)
1. **No country→currency map, and no category, subcategory or brand names in the item.** "Prices per country" cannot be derived, so the CRM shows prices per currency plus the enabled-country and availability chips. Category, subcategory and brand appear as their raw ids. Getting names would need a Contract B extension on the website (follow-up).
2. **`status` and `stockStatus` are not enforced as enums on the website** (`:82`, `:95`). The CRM stores them as bounded text. `is_active` is true only for exactly `'published'`, and unknown values do not cause the item to be skipped.
3. **`sku` can be `""`** when the DB value is not a string (`:81`), although the website DB has `sku text not null unique` (`../_ref_oboya_website/supabase/migrations/20260819_marketplace_products.sql:7`). The CRM stores an empty sku as `null`.
4. **`imageUrl` is resolved against the request `url.origin`** (`:56`, `:73-74`). Behind a proxy, a relative image could resolve to an internal host. The CRM keeps only `https:` URLs (plus `http://localhost` outside production).
5. **The 120/min limit is per instance**, so a 429 can come back even at low volume. The runner treats a 429 as "stop and resume" (see below).

## Design decisions
- **Standard columns (rule 6).** `crm_products` keeps `created_at` and `updated_at`. It has **no `owner_id`, `created_by` or `deleted_at`**, and this exception is documented in the migration header, in `docs/PRODUCTS-SYNC.md` and in the new AGENTS.md row. The reasons:
  - the rows are system-owned mirrors written only by the service role, so `created_by` would always be null and ownership is meaningless;
  - rows are never deleted, so retirement is `is_active=false` plus `missing_since`, and the website soft delete is mirrored in `website_deleted_at`.
- **No audit trigger** on the products tables. Sync volume would flood `crm_audit_logs`, the website keeps its own product history (`cms_products_history`), and run outcomes are kept in the sync state.
- **Timestamps.** `website_updated_at` and `website_deleted_at` are `timestamptz` (microsecond precision, the same as the source).
  - zod keeps them as **strings**, validated with the website's own `TS_RE` (`catalog-export.server.ts:19`), and TypeScript never calls `new Date()` on them;
  - they travel inside jsonb to the RPC and are cast with `::timestamptz` **in SQL**, so nothing is lost;
  - the exact original strings remain in `raw_payload`;
  - text is unnecessary because the CRM never builds a cursor from them (cursors are opaque, and only `nextCursor` is stored).
- **`is_active` is a stored generated column:** `website_status = 'published' and website_deleted_at is null and missing_since is null`. No code path can set it inconsistently.
- **SKU uniqueness.** The column has a unique index, and nulls are allowed.
  - If an incoming item's sku is held by a **different** CRM id, the holder must have been purged on the website or renamed there without the CRM seeing it yet, because website skus are unique.
  - In that case the holder gets `sku=null` and `missing_since=coalesce(missing_since, now())` in the same statement, and the conflict is counted as `skuConflicts`.
  - If the holder still exists, its own later update restores its sku and clears `missing_since`.
- **Item validation: skip, do not fail the page.**
  - A malformed item is skipped and counted as `skipped`. Up to 5 `{id?, issue}` samples are kept in the state, holding issue codes only and never values.
  - A skipped item that still has a valid `id` is passed as `p_seen_ids`, so a CRM-side parser bug cannot deactivate it during a sweep.
  - An envelope that is not `{items: array ≤200, nextCursor: string matching the cursor regex | null}` fails the run, and the cursor is not advanced.
- **Lock.** The singleton state holds `lock_token` and `lock_expires_at`, with a lease of 120 s, which is longer than `maxDuration` 60 s.
  - `begin` refuses while the lease is live, giving `skipped/locked`.
  - Every `apply_page` and `finish` checks the token and the lease, and raises `lock_lost` otherwise, so a zombie run cannot write.
- **Mode selection** (in `begin`, so it is atomic). The run is a **full sweep** if:
  - the caller asked for `full`; or
  - a sweep is in progress, in which case it is resumed rather than restarted; or
  - `last_sweep_completed_at` is null or older than **7 days**.

  Otherwise it is incremental from `incremental_cursor`. With the daily cron this means one sweep per week, plus any manual "Full".
- **Sweep completion.**
  - Each sweep page sets `last_seen_sweep_id = sweep_id` on the upserted and seen ids.
  - Only when a sweep page returns `nextCursor = null`, the same transaction:
    1. sets `missing_since = now()` where `last_seen_sweep_id is distinct from sweep_id and missing_since is null`;
    2. sets `last_sweep_completed_at = now()`;
    3. sets `incremental_cursor` to the sweep's last non-null cursor;
    4. clears the sweep.
  - **Guard:** a sweep that saw 0 items deactivates nothing and records `sweep_empty`.
  - An incomplete sweep never deactivates anything.
- **Cursor persistence.** The cursor is persisted **in the same transaction as the page upsert**. A failure after page N therefore resumes at page N+1, and the failed page is simply re-fetched.
  - Only a non-null `nextCursor` replaces the stored cursor, so the last page is re-read next time, which is safe because upserts are idempotent.
  - The data columns and `updated_at` change only when `raw_payload is distinct from excluded.raw_payload`. `synced_at` always moves.
- **Errors** (stored sanitised as an allowlisted `last_error_code` plus the HTTP status, never response bodies, URLs, headers or secrets).

  | Error | Code | Effect |
  |---|---|---|
  | 400 | `cursor_rejected` | Clears the active cursor: incremental restarts from null; a sweep restarts with a new id next run |
  | 401 | `unauthorized` | Secret mismatch or clock skew |
  | 429 | `rate_limited` | Stores `retry_after_until = now + clamp(Retry-After, 1..3600)`, ends the run with `partial` (or `skipped` if no page was applied), and makes `begin` skip until then |
  | 500/503 | `upstream_error` | Cursor kept |
  | Timeout or network | `network` | Cursor kept |
  | Bad envelope | `invalid_response` | Cursor kept |
  | Lock lost | `lock_lost` | Run stops |
  | DB error | `db_error` | Run stops |
- **Budget.**
  - Routes use `maxDuration = 60`, and the runner has a 45 s budget.
  - A new page starts only if ≥10 s are left. Each fetch uses `AbortSignal.timeout(min(15 s, remaining))`, with `limit=200` and at most 100 pages per invocation.
  - When the budget runs out, the run status is `partial` with `done:false`.
- **Fetch hardening.**
  - `redirect: "error"`, so a signed header is never replayed to another host.
  - `cache: "no-store"`.
  - The response is rejected if `content-length` is over 5 MB, or the read body is over 5 MB.
  - `search = "?limit=200" + (cursor ? "&cursor=" + cursor : "")`, where the cursor has already been checked against `^[A-Za-z0-9_-]{1,700}$`, so no encoding is needed.
  - The fetched URL is the string `origin + pathname + search`, and the signature covers `pathname + search` of that exact string.
- **Env** (`src/lib/crm/products/env.server.ts`, server-only):
  - `WEBSITE_CATALOG_URL` must be a full endpoint URL using `https:` (or `http://localhost` / `127.0.0.1` when not in production), with no query, hash or credentials. The pathname is taken from it.
  - `CRM_CATALOG_SECRET` is trimmed and must be ≥32 characters and ≠ the trimmed `INBOUND_LEADS_SECRET`.
  - The result is `{ok:true,...} | {ok:false, reason: missing_url|invalid_url|missing_secret|secret_too_short|secret_reused}`. Only `configured` and `reason` ever reach the client.
  - Without the configuration, the sync is disabled, the page shows that, the cron returns 200 `{status:"skipped",reason:"not_configured"}`, and "Sync now" returns 503 `not_configured`.
- **"Sync now" permission.** It uses `crmGuard("products","edit")`, which is matrix-driven; by default only super_admin has edit. It is rate-limited with `crm_rate_limit_hit('products.sync', 3, 300)` (the bucket name has no `:`). In this read-only module, `products.edit` means "may trigger sync"; this is documented in the Setup matrix copy.
- **No products list API.** The list is server-rendered from URL `searchParams`, and the client search and filters only push the URL, which keeps the surface smaller. The only new APIs are `sync` and `cron`.
- **Roadmap partial capabilities.** `RoadmapModule` gains an optional `plannedCapabilityKeys?: string[]` (a subset of `capabilityKeys`, allowed on live entries only). Products becomes `status:"live"` with `module:"products"` and `plannedCapabilityKeys:["priceBooks","lineItems"]`, so `catalogSync`, `multiCurrency` and `activeFlag` are live. The products page shows a small "Coming next" card listing the planned ones, using the `roadmap.modules.products.capabilities.*` copy.

## Database: `supabase/migrations/20261130000000_crm_products.sql`
No `begin`/`commit`. It is idempotent (`if not exists`, `drop policy if exists`, `create or replace`, guarded `add column`). It starts with `set local lock_timeout='5s'`.

1. **Permission first.** This block must be the **first `$json$` in the file**, because the permissions test regex takes the first match (`src/lib/crm/permissions/__tests__/permissions.test.ts:69`).
   - `crm_add_module_permissions(matrix,'products',$json${"super_admin":"full","sales_manager":["view"],"sales_rep":["view"],"read_only":["view"]}$json$::jsonb)`.
   - It is followed by the `do $$` assertion copied from `20261128000000_crm_automation.sql:32-52`, with `products` in place of automation.
2. **`crm_products`:**
   - `id text pk check (length 1..200, no control chars, no `"\,()`)`;
   - `sku text`, plus `unique index crm_products_sku_key on (sku)`;
   - `name jsonb not null`, `short_description jsonb not null` (both checked to be objects);
   - `brand_id text`, `category_id text`, `subcategory_id text`;
   - `sale_mode text check in (stock,quote)`;
   - `moq int check ≥1`;
   - `prices jsonb` (object), `enabled_countries jsonb`, `availability jsonb`;
   - `stock_status text` (≤32), `stock_quantity int`, `unlimited_stock bool`;
   - `color_variants jsonb` (array), `tags text[]`, `image_url text`;
   - `website_status text` (≤32), `website_deleted_at timestamptz`, `website_updated_at timestamptz not null`;
   - `missing_since timestamptz`, `last_seen_sweep_id uuid`;
   - `is_active bool generated always as (...) stored`;
   - `synced_at timestamptz not null`;
   - `raw_payload jsonb not null check (pg_column_size ≤ 65536)`;
   - `search_text text generated always as (lower(coalesce(sku,'') || ' ' || name->>'en' || ' ' || name->>'pt-BR' || ' ' || name->>'es' || ' ' || name->>'zh-CN')) stored`;
   - `created_at`, `updated_at`.
   - Indexes: gin trigram on `search_text`, plus `(category_id)`, `(is_active)` and `(website_updated_at)`.
3. **`crm_products_sync_state`**, a singleton (`id boolean primary key default true check (id)`, with the row seeded `on conflict do nothing`):
   - `incremental_cursor text`;
   - `sweep_id uuid`, `sweep_cursor text`, `sweep_started_at`, `sweep_seen int`, `last_sweep_completed_at`;
   - `lock_token uuid`, `lock_expires_at`;
   - `current_mode`, `last_trigger` (`cron|manual`), `last_actor uuid`;
   - `last_started_at`, `last_finished_at`, `last_success_at`;
   - `last_status` (`ok|partial|skipped|failed`), `last_mode`;
   - `last_counts jsonb` (`{pages,received,upserted,unchanged,skipped,skuConflicts,deactivated,done}`);
   - `last_error_code` (an allowlist check), `last_error_status int`, `last_error_at`, `last_skip_samples jsonb` (≤5);
   - `retry_after_until`;
   - `created_at`, `updated_at`.
   - Both cursor columns are checked against `^[A-Za-z0-9_-]{1,700}$`.
4. **RLS and grants.**
   - Both tables have RLS enabled. `revoke all on both from anon, authenticated` is needed because the default privileges grant all, as the PGlite bootstrap mirrors (`automation-engine.test.ts:51`).
   - `grant select on crm_products to authenticated`, with policy `crm_products_select` for select to authenticated `using (crm_has_permission('products','view'))`. `crm_has_permission` requires an active user (`20261116000100_crm_core.sql:394-412`).
   - There are no insert, update or delete policies or grants.
   - The state table has no policies and no grants to clients.
5. **Functions** (`security definer`, `set search_path = public, pg_temp`). The first three get `revoke all ... from public, anon, authenticated` and `grant execute ... to service_role` only:
   - `crm_products_sync_begin(p_mode text, p_trigger text, p_actor uuid, p_lease_seconds int default 120) returns jsonb`. It returns `{token, mode, cursor, sweepId}` or `{skipped:'locked'|'retry_after', retryAfterUntil?}`. It uses `select ... for update` on the singleton.
   - `crm_products_sync_apply_page(p_token uuid, p_items jsonb, p_seen_ids text[], p_next_cursor text, p_skip_samples jsonb) returns jsonb`. It does the upsert, sku-conflict release, seen marking, cursor update and sweep completion as described above, and returns the page counts.
   - `crm_products_sync_finish(p_token uuid, p_status text, p_counts jsonb, p_error_code text, p_error_status int, p_retry_after_seconds int) returns jsonb`. It releases the lock and writes the summary. On `cursor_rejected` it clears the active cursor or sweep.
   - `crm_products_sync_status() returns jsonb`, granted to authenticated and service_role. It requires `crm_has_permission('products','view')`, otherwise it raises 42501. It returns `lastStartedAt, lastFinishedAt, lastSuccessAt, lastStatus, lastMode, lastCounts, lastSweepCompletedAt, sweepInProgress, running (live lease), retryAfterUntil`. It adds `lastErrorCode` and `lastErrorStatus` only if `crm_has_permission('products','edit')`. It never returns cursors, tokens or the actor id.
   - `crm_product_categories() returns table(category_id text, subcategory_id text, n int)`, **security invoker**, stable, granted to authenticated, so RLS applies.

## App
- **Pure (builder-crm-data):**
  - `src/lib/crm/products/signing.ts`: `signCatalogRequest(secret, pathAndSearch, t)` and `buildCatalogSearch(limit, cursor)`.
  - `src/lib/crm/products/catalog-schema.ts`: zod for the envelope and the item, plus `parseCatalogPage(json) → {items, seenIds, skipped, samples, nextCursor} | {error:'invalid_response'}`. Limits: name/shortDescription strings ≤500/≤5000, tags ≤100×≤100, colorVariants ≤100, currency keys `^[A-Z]{3}$` with finite values ≥0, country and availability keys `^[A-Za-z0-9_-]{1,40}$` with booleans, `stockQuantity` an integer or null, `imageUrl` an https URL or null.
  - `src/lib/crm/products/sync-runner.ts`: `runCatalogSync({mode, trigger, actorId, store, fetchPage, now, budgetMs})` with an injected `store` (begin, applyPage, finish) and an injected `fetchPage`. It holds no I/O.
  - `src/lib/crm/products/env.server.ts`.
  - `src/lib/crm/products/api-contract.ts`: `SyncRequestSchema {mode: incremental|full}`, `SyncResult {status, mode, done, counts, errorCode?}` and `SyncStatus`.
  - `src/lib/crm/products/sync-status.ts`: `getSyncStatus(userClient)`, which calls the status RPC.
- **Service role (builder-crm-data):** `src/lib/crm/server/admin-only/products-sync.ts` provides `runProductsSync({mode, trigger, actorId})`. It wires the service-client store RPCs and the real `fetch`, and if the config is not ok it returns `{status:'skipped', reason:'not_configured'}` without touching the DB.
- **Routes (builder-crm-data):**
  - `src/app/api/crm/products/cron/route.ts`: a copy of the pattern in `src/app/api/crm/automation/cron/route.ts:1-26`. It returns 503 without `CRON_SECRET` and 401 on bad auth, then runs incremental (the runner escalates to a sweep when one is due). It returns 200 for `ok/partial/skipped` and 502 for `failed`. GET and POST.
  - `src/app/api/crm/products/sync/route.ts`: POST. It runs `crmGuard("products","edit")`, then the rate limit (following `src/app/api/crm/automation/run/route.ts:15-21`), then zod on the body, then the runner.
    - It returns 200 for `ok`, `partial` or `skipped`; 409 when locked; 503 when not configured; 502 when failed; 429 when the local rate limit is hit.
    - It uses `dbErrorResponse` for unexpected errors.
  - Both routes set `export const maxDuration = 60` (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/02-route-segment-config/maxDuration.md`) and `dynamic = "force-dynamic"`.
- **`vercel.json`:** add `{ "path": "/api/crm/products/cron", "schedule": "0 1 * * *" }`.
- **Read side (builder-crm-objects):**
  - `src/lib/crm/products/query.ts`: zod over `searchParams` with `q` (≤100, `%` and `_` escaped for `ilike` on `search_text`), `category`, `subcategory`, `active` (`active` (default) | `inactive` | `all`), `page` (1..1000) and `sort` (`name`, `sku`, `updated`, with `name` sorted by `name->>en`).
  - `src/lib/crm/products/repository.ts`: `listProducts(client, query)` (50 per page, exact count, explicit select without `raw_payload`), `getProduct(client, id)` and `listCategories(client)`, all through the user client.
  - `src/lib/crm/products/format.ts`: `localized(name, locale)` falls back to the locale, then en, then any non-empty value, then the sku. `formatPrice(amount, currency, locale)` uses `Intl.NumberFormat`, falling back to `CODE 0.00` for an unknown code. `countryLabel(code, locale)` uses `Intl.DisplayNames`.
  - `src/app/(crm)/products/page.tsx`: `requireCrmAuth()`, then `can('products','view')` or `<AccessDenied/>`. It renders `ProductsListView`, `ProductSyncCard` and `ProductsComingNext`.
  - `src/app/(crm)/products/[id]/page.tsx`: the same auth, and `notFound()` when the product is not found.
  - `src/components/crm/products/ProductsListView.tsx`: search (debounced URL push), category select, active select, and a DataTable from `src/components/crm/data-table`. Columns: thumbnail, name, SKU, category/subcategory ids, sale mode, active pill, prices summary (2 currencies plus "+n"), synced at. Below `md` it becomes a card list. There is an empty state and pagination.
  - `ProductDetail.tsx`: header (name, SKU, active and website status pills), overview (brand/category/subcategory ids, sale mode, MOQ, stock), a prices table per currency, markets (enabled countries and availability chips), color variants, descriptions (current locale with a locale switcher), and sync metadata (website updated, deleted on site, missing since, synced at, id).
  - The image is rendered as a plain `<img loading="lazy" referrerPolicy="no-referrer">` with https only and an eslint-disable comment explaining why `next/image` is not used. There is no `next.config.ts` change.
  - There are no edit actions anywhere.
- **UI and shell (builder-crm-ui):**
  - `src/components/crm/products/ProductSyncCard.tsx` shows last success, last finished, status, counts, the last full sweep, "sweep in progress" and "rate limited until".
    - The error code is shown only to users with edit, mapped to i18n.
    - The "Sync now" button plus a mode select (incremental/full) appear only with `can('products','edit')`. The button POSTs to `/api/crm/products/sync`, shows a toast and calls `router.refresh()`.
    - When `configured=false`, a disabled state shows the reason key, and the button is disabled with `aria-disabled` and an explanation.
  - `src/components/crm/products/ProductsComingNext.tsx`.
  - In `roadmap.ts`, add the type field and update the products entry (`src/lib/crm/roadmap.ts:26-42`, `:49-57`).
  - `navigation.ts` needs no code change: the live roadmap item already carries `module` (`src/lib/crm/navigation.ts:67-78`).

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 0 | Contracts and registration: `CRM_MODULES += "products"`, `BUILTIN_MATRIX` defaults (manager, rep and read_only get `VIEW`), the `api-contract.ts` types, `messages/en/products.json` skeleton plus registration, the AGENTS.md "Products" row and the rule-6 exception note | builder-crm-data | `src/lib/crm/types.ts`, `src/lib/crm/permissions/defaults.ts`, `src/lib/crm/products/api-contract.ts`, `messages/en/index.ts`, `messages/en/products.json`, `AGENTS.md` | no (first) |
| 1 | Migration; PGlite test; signing, schema, runner and env; admin-only wiring; status helper; cron and sync routes; `vercel.json`; `.env.example`; permissions test; RLS test; docs | builder-crm-data | `supabase/migrations/20261130000000_crm_products.sql`, `src/lib/crm/products/{signing,catalog-schema,sync-runner,env.server,sync-status}.ts` + `__tests__/{signing,catalog-schema,sync-runner}.test.ts`, `src/lib/crm/server/admin-only/products-sync.ts`, `src/lib/crm/server/__tests__/products-sync-db.test.ts`, `src/app/api/crm/products/{cron,sync}/route.ts`, `vercel.json`, `.env.example`, `src/lib/crm/permissions/__tests__/permissions.test.ts`, `tests/rls/products.test.ts`, `docs/PRODUCTS-SYNC.md`, `docs/SUPABASE.md` (env table `:116-129`), `docs/SECURITY.md` (new §4c, plus `:65`, `:67`), `messages/en/setup.json` (`modules.products`) | yes, after 0 (no shared files with 2 and 3) |
| 2 | Query, repository and format with vitest; list and detail pages and components; products-namespace copy for the list and detail | builder-crm-objects | `src/lib/crm/products/{query,repository,format}.ts` + `__tests__/{query,format}.test.ts`, `src/app/(crm)/products/page.tsx`, `src/app/(crm)/products/[id]/page.tsx`, `src/components/crm/products/{ProductsListView,ProductDetail,ProductPrices}.tsx`, `messages/en/products.json` (keys `products.list.*`, `products.detail.*`, `products.fields.*`, `products.filters.*`) | yes, after 0. **Shares `messages/en/products.json` with task 3:** each owns disjoint top-level keys, and they run sequentially for that file only (2 then 3) |
| 3 | Sync card, Coming-next card, roadmap and nav copy, navigation test, e2e | builder-crm-ui | `src/components/crm/products/{ProductSyncCard,ProductsComingNext}.tsx`, `src/lib/crm/roadmap.ts`, `src/lib/crm/__tests__/navigation.test.ts`, `messages/en/{roadmap,nav}.json`, `messages/en/products.json` (keys `products.sync.*`, `products.comingNext.*`), `e2e/products.spec.ts` | yes, after 0 (products.json after 2; e2e after 1 and 2) |
| 4 | Apply the migration via the pooler with a dry run first; confirm the module assertion, `select * from crm_products_sync_state`, and the grants with `\dp crm_products*` | orchestrator | — | after 1 + security review |
| 5 | Mirror `products`, `setup`, `roadmap` and `nav` keys to pt-BR, es and zh-CN, and register `products` in `messages/{pt-BR,es,zh-CN}/index.ts` | i18n | `messages/{pt-BR,es,zh-CN}/*` | after 1–3 |
| 6 | reviewer, plus security-reviewer (the diff touches `supabase/`, `src/lib/crm/server/admin-only`, `src/app/api/**` and `.env.example`). At most 2 fix loops | reviewer, security-reviewer | — | last |

Note: `src/app/(crm)/products/page.tsx` (task 2) imports the two task-3 components. Task 3 must first create them with their final props (`{configured:boolean; reason?:string; status:SyncStatus|null; canSync:boolean}` and `{}`), or task 2 stubs the imports and task 3 fills them in. Coordinate through the props in `api-contract.ts`, which are defined in task 0.

## i18n
New/changed keys in `messages/en/` (the `products` namespace is new):
- `products.title`, `products.singular`, `products.description`
- `products.list.{searchPlaceholder,empty,emptyFiltered,count,pageOf,previous,next}`
- `products.filters.{category,subcategory,allCategories,active,activeOnly,inactiveOnly,all}`
- `products.fields.{name,sku,brand,category,subcategory,saleMode,moq,stockStatus,stockQuantity,unlimitedStock,tags,colorVariants,image,prices,enabledCountries,availability,websiteStatus,websiteUpdatedAt,websiteDeletedAt,missingSince,syncedAt,id,shortDescription}`
- `products.saleMode.{stock,quote}`
- `products.status.{active,inactive,draft,published,archived,deletedOnSite,missingOnSite,unknown}`
- `products.detail.{overview,pricesTitle,pricesEmpty,marketsTitle,variantsTitle,descriptionTitle,syncTitle,notFound,noImage,currency,amount,unlimited,none}`
- `products.sync.{title,notConfigured,reason.missing_url,reason.invalid_url,reason.missing_secret,reason.secret_too_short,reason.secret_reused,lastSuccess,lastRun,never,lastFullSweep,sweepInProgress,running,rateLimitedUntil,counts,mode,modeIncremental,modeFull,syncNow,syncing,result.ok,result.partial,result.skipped,result.locked,result.failed,result.rateLimited,result.notConfigured,error.cursor_rejected,error.unauthorized,error.rate_limited,error.upstream_error,error.network,error.invalid_response,error.lock_lost,error.db_error,error.sweep_empty,status.ok,status.partial,status.skipped,status.failed}`
- `products.comingNext.{title,description}`
- `setup.modules.products` = "Products" (with matrix help noting that "Edit" means "Sync now")
- `roadmap.modules.products.capabilities.catalogSync` (reworded: "Scheduled and on-demand sync of products, SKUs, prices and availability from the website catalog") and `roadmap.modules.products.summary` (reworded for live)
- `nav.products` = "Products"

## Acceptance criteria
- [ ] **Migration.** The migration applies to a fresh DB and applies a second time without error, in PGlite (all migrations, then the `>= 20261128` files again; `automation-engine.test.ts:56-59` picks it up). The matrix has `products` with `full / ["view"] / ["view"] / ["view"]`, and the assertion raises if the cell is missing.
- [ ] **Signing vitest.** `signCatalogRequest("s".repeat(32), "/p?limit=10", 1_800_000_000)` equals the website vector. A verbatim copy of the website's `verifyCatalogSignature` (fixture inside the test, with a cited source) accepts the CRM-signed header for both `?limit=200&cursor=<c>` and the empty search. Changing a single byte of the search or path fails verification.
- [ ] **Item validation vitest:**
  - a valid page parses;
  - an item with a bad `updatedAt` (not matching `TS_RE`), a negative price, a non-https image or an oversized tag is skipped and counted;
  - its `id` goes into `seenIds`;
  - a bad envelope or cursor gives `invalid_response`;
  - `updatedAt` stays byte-identical (`"2026-11-30T12:00:00.123456+00:00"`).
- [ ] **PGlite (idempotent upsert).** Applying the same page twice leaves the row count, `updated_at` and `raw_payload` unchanged, `synced_at` advances, and `website_updated_at` keeps microseconds (`to_char(... 'US')`). `is_active` is true only for `published` with no deletion, and becomes false when `deletedAt` is set.
- [ ] **PGlite (sweep).**
  - A completed sweep (last page with `nextCursor=null`) sets `missing_since` on unseen rows and leaves them `is_active=false`, while the rows are still present (count unchanged).
  - An **incomplete** sweep (the run stops after page 1 of 2) deactivates nothing.
  - A sweep seeing 0 items deactivates nothing and records `sweep_empty`.
  - A reappearing id clears `missing_since`.
  - An sku conflict releases the old holder's sku.
- [ ] **PGlite (lock and grants).**
  - A second `begin` within the lease gives `skipped/locked`, and an expired lease can be taken over.
  - `apply_page` with a stale token raises `lock_lost`.
  - The `authenticated` role cannot select, insert, update or delete `crm_products_sync_state`, cannot insert, update or delete `crm_products`, and cannot execute `begin`, `apply_page` or `finish`.
  - `crm_products_sync_status()` hides `lastErrorCode` from read_only and shows it to an admin.
- [ ] **Runner vitest** (fake store and fetch):
  - **Resume after a mid-run failure:** page 2 returns 500, so the run is `failed` and the stored cursor is page 1's `nextCursor`; the next run requests `&cursor=<that>` and completes.
  - **429:** `Retry-After: 120` gives status `partial` with `retry_after_until` set, no further fetch in that run, and the next `begin` before the deadline skipped.
  - **Budget:** stops at the budget with `done:false`.
  - **Mode:** incremental escalates to a sweep when the last sweep is >7 days old or missing.
  - **400:** with a cursor gives `cursor_rejected`, and the cursor is cleared.
  - **Last page:** with `nextCursor=null`, the stored cursor stays the last non-null value.
- [ ] **Routes vitest** (or a route test with mocks):
  - **cron:** no `CRON_SECRET` gives 503; bad bearer gives 401; catalog env missing gives 200 `{status:"skipped",reason:"not_configured"}`.
  - **sync:** without `products.edit` gives 403; invalid body gives 400; the 4th call in 5 minutes gives 429; env missing gives 503.
- [ ] **`npm run test:rls`** (`tests/rls/products.test.ts`, using fixed fixture ids `rls-fixture-product-1` and `-2` upserted by the service role, **never deleted**):
  - admin, Ricardo, Lucas and Wei can each read both rows; anon reads nothing;
  - insert, update and delete by every role (including super_admin) are refused;
  - `crm_products_sync_state` select and update are refused for every role;
  - `rpc('crm_products_sync_begin')` is refused for authenticated;
  - `rpc('crm_products_sync_status')` works for Wei without error fields and for admin with them.
- [ ] **`e2e/products.spec.ts`:**
  - the setup upserts the fixture `e2e-product-1` through the service role (published, prices `{BRL, USD}`), never deleting it;
  - Lucas opens `/products`, searches by SKU, sees the row, opens the detail, sees both currency prices and no edit button;
  - the sync card is present, and the "not configured" or last-sync text is visible;
  - Lucas sees no "Sync now"; an admin sees it (disabled when the env is missing);
  - this is repeated at 375px with `expectNoHorizontalScroll` (pattern in `e2e/automation.spec.ts:37-40`).
- [ ] **Roadmap.** `navigation.test.ts` passes: products is live with `module:"products"`, `plannedCapabilityKeys` is a subset of `capabilityKeys` and appears only on live entries, and the sidebar item is hidden without `products.view`.
- [ ] **Configuration and docs.**
  - `.env.example` lists `WEBSITE_CATALOG_URL` and `CRM_CATALOG_SECRET` (commented, with the ≥32 and ≠ `INBOUND_LEADS_SECRET` notes, and no `NEXT_PUBLIC_`).
  - `vercel.json` has 3 crons.
  - `docs/PRODUCTS-SYNC.md` covers:
    - env and rotation;
    - the contract reference;
    - modes and the 7-day sweep;
    - the lock and lease;
    - 429 and resume;
    - deactivation semantics;
    - the rule-6 exception;
    - the error codes;
    - a manual curl check;
    - runbook steps: reset the cursor and force a full sweep using SQL as the service role.
- [ ] `npm run lint && npm run i18n:check && npm test && npm run build && npm run test:e2e && npm run test:rls` pass.

## Risks / notes
- **Security-relevant (security-reviewer required).**
  - The migration is new: RLS, the grant revokes against the default privileges, definer functions, and execute grants that are service_role only.
  - The service role is used in `admin-only/products-sync.ts`.
  - There are 2 new `/api/crm/products/*` routes. The cron route authenticates with a bearer, not `crmGuard`, like the existing crons.
  - There are 2 new server secrets in `.env.example`.
  - Review focus:
    - no secret, signature or cursor appears in logs, state or responses;
    - `redirect:"error"`;
    - the error allowlist;
    - `products.edit` gating plus the rate limit;
    - `crm_products_sync_status` leaks nothing to view-only users;
    - `search_text` and `ilike` escaping;
    - the image URL scheme check.
- **Daily cadence vs resume.** With one Vercel cron a day, a sweep interrupted by 429 or the time budget resumes the next day. That is fine at the current catalog size (a few pages of 200); if the catalog grows, add a more frequent schedule (Pro plan) or more "Sync now" runs. pg_cron cannot be used because the sync needs HTTP plus a secret.
- **Clock skew.** The ±300 s window depends on Vercel time on both sides. Repeated `unauthorized` errors point to a secret mismatch first.
- **Stale incremental reads.** The website's `updated_at` is the transaction start time, so a late commit can land behind the cursor. The weekly sweep covers this (Contract B §Cursor). A manual "Full" run is the escape hatch.
- **Empty-sweep guard.** It prevents a website outage that returns `[]` from retiring the whole catalog. A legitimately empty catalog therefore needs a manual SQL step (documented).
- **Ids only.** Category and brand are shown as raw ids until Contract B adds names (Divergence 1). Plan a website follow-up.
- **Working-tree overlap.** `docs/INBOUND-LEADS.md` is modified and uncommitted (inbound verification work), so do not edit it here. The list of session-less routes (`docs/INBOUND-LEADS.md:88`) should gain `/api/crm/products/cron` once that work lands.
- **PGlite re-run.** The harness re-runs every file `>= 20261128` (`automation-engine.test.ts:59`), so the new migration must stay strictly idempotent, including the singleton seed and the generated columns (guard them with `add column if not exists`).
