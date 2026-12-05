# XBB (销帮帮) customer import — Accounts + Contacts from Excel, parsed in the browser

- status: built — local checks green (lint, i18n, test, build); pending: migration dry run + apply, e2e, test:rls on test project
- requested: 2026-12-05 · by: project owner (via orchestrator)

## Goal
Admins import customers exported from 销帮帮 (XBB CRM) as `.xlsx` into CRM **Accounts** (plus **Contacts** from the 添加联系人 sub-table). There are two export formats: "我的客户" (format A) and "公海池" (format B). The admin may select one file or both at once.

Everything heavy runs **in the browser**:
- reading the xlsx;
- header detection;
- continuation-row folding;
- normalization;
- in-file and cross-file merge;
- matching against existing CRM accounts;
- owner mapping;
- shaping into the CRM payload.

The server only receives already-standardized batches. It validates them (zod), checks the owners, enforces **fill-empty-only** updates in SQL, and writes through the **user-scoped client**, so RLS, guard triggers and audit triggers all apply. A new permission module `setup_import` keeps the feature admin-only by default (`super_admin: full`, every other role `none`), while staying grantable in Setup › Access.

**Out of scope:**
- other XBB objects (opportunities, follow-ups, contracts);
- picklist mapping of 客户分级/客户行业/客户来源 into `segment`/`industry`/`lead_source` (these go into the description; mapping them is a follow-up);
- an undo or rollback of an import;
- server-side xlsx parsing.

## Codebase facts the plan relies on
- **Accounts and contacts use the generic object API.** Both are served by `/api/crm/objects/[object]` (`src/app/api/crm/objects/[object]/route.ts`); there is no `src/app/api/crm/accounts` dir. The configs are `src/lib/crm/objects/{account,contact}.ts`.
- **`crm_accounts` columns** (`supabase/migrations/20261116000300_crm_objects.sql:175-206`):
  - `name`, `type` (`customer|prospect|distributor|partner|other`, not null), `country_code`/`billing_country_code` (`^[A-Z]{2}$`), `segment`, `industry`, `website`, `phone`, `email`, `tax_id`, `billing_street|city|state|postal_code`, `description`;
  - **`external_ref text` (no unique index today)**, `owner_id` (not null).
- **`crm_contacts` columns** (`:229-254`): `first_name`, `last_name` (required, 1..120), `email`, `phone`, `mobile`, `title`, `department`, `country_code`, `description`, `external_ref`, `owner_id`.
- **Entity links.** Accounts link to group companies through `crm_account_entities(account_id, entity_id, is_primary)`. The default entity is `DEFAULT_ENTITY_ID` in `src/lib/crm/inbound/map.ts:3`. `splitContactName` (`:32`) is pure and reusable.
- **RLS on accounts and contacts** (`20261116000400_crm_rls.sql:79-115`):
  - insert needs `crm_can_write() && crm_has_permission(module,'create') && crm_can_see(owner_id)`;
  - update needs the edit permission plus `crm_can_see(owner_id)`;
  - select needs `crm_can_see(owner_id)` and **also shows soft-deleted rows to super_admin**. Every read in this feature must therefore filter `deleted_at is null` explicitly.
- **Triggers.** The guard trigger (latest in `20261128000000_crm_automation.sql:395-483`) checks owner changes and parent references. Meta triggers set `created_by`/`updated_by`. Audit triggers (`20261116000500_crm_audit.sql:116-123`) write the audit log, so nothing app-side writes audit.
- **Auth helpers.**
  - `crmGuard(module, action)` and `requireCrmAuth()` live in `src/lib/crm/server/require-crm-auth.ts`.
  - "Admin" means `role === "super_admin"`: `crm_is_admin()` in SQL, and `canAccessUser` gives super_admin every action (`src/lib/crm/permissions/access-resolve.ts:19,55`).
  - `CrmUser.visibilityScope` is available on the guard.
- **Setup API helpers.** `parseBody`, `jsonError` and `dbErrorResponse` are in `src/lib/crm/setup/api.server.ts`. The rate limiter is the `crm_rate_limit_hit(p_bucket,p_max,p_window_seconds)` RPC; see its use in `src/app/api/crm/products/sync/route.ts:15-21`.
- **Adding a permission module.** The precedent is `plans/products-catalog.md` task 0/1:
  - add the module to `CRM_MODULES` in `src/lib/crm/types.ts:3-24`;
  - add it to `BUILTIN_MATRIX` in `src/lib/crm/permissions/defaults.ts`;
  - the migration's first `$json$` block uses `crm_add_module_permissions` plus an assertion (`20261130000000_crm_products.sql:21-46`);
  - add a `$json$` equality test, and update the `without(...)` list in `src/lib/crm/permissions/__tests__/permissions.test.ts:53-54`;
  - add a `setup.modules.<module>` label.
- **Setup navigation.** The Setup nav lives in `src/lib/crm/navigation.ts:118-132` (module-gated leaves). `SetupLanding` (`src/components/crm/setup/SetupLanding.tsx`) renders every visible setup leaf with `setup.landing.hints.<labelKey>`.
- **Lazy loading.** A library imported inside an event handler with `await import()` is split out of the page bundle: `node_modules/next/dist/docs/01-app/02-guides/lazy-loading.md` §"Loading External Libraries" (`:97-130`). Route segment `maxDuration`: `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/02-route-segment-config/maxDuration.md`.
- **No xlsx library is installed** (`package.json`).

## Design decisions

### XLSX library: `read-excel-file` (new dependency, task 2)
- **Why this library:**
  - It is browser-first, MIT-licensed and small: tens of KB gzipped, against about 1 MB for `exceljs`.
  - It is maintained on the npm registry.
  - It reads a sheet by name (`{ sheet: "导入文档" }`), so the 19 `hiddenSheetN` sheets and `导入说明和示例` are never parsed.
- **Rejected alternatives:**
  - SheetJS from the npm registry is stale (0.18.5) with known prototype-pollution and ReDoS advisories, and the CDN tarball bypasses registry auditing.
  - `exceljs` is heavy and drags in node-oriented deps.
- **Version check.** The builder must check the current package exports (`read-excel-file` vs `read-excel-file/browser`, and `/node` for vitest) and `npm audit` the resolved tree, and record the version and the reason in the report (AGENTS rule 4).
- **Lazy loading.** It is imported **only** from `src/lib/crm/import/xbb/read-xlsx.ts`, and that module is loaded with `await import()` inside the file-select handler, so it is not in the initial `/setup/import` chunk and never on other pages.
- **Test-only dependency.** `write-excel-file` (same author, MIT) is added as a devDependency only. It builds a tiny synthetic workbook in memory for one adapter test and for e2e. No real XBB file is ever committed.

### Parsing (pure, framework-free; input `unknown[][]` rows)
- **Sheet.** Use `导入文档`, falling back to the first sheet if the name is missing; if neither has the header, fail with error `sheetNotFound`.
- **Header detection.**
  - Scan the first 10 rows for the row containing a cell equal to `客户名称` (after stripping markers). That row and the next 2 rows form the 3-level header.
  - Merged cells arrive as `null` beyond their top-left cell. Forward-fill level 1 across nulls; forward-fill level 2 only while its level-1 parent is unchanged; do the same for level 3.
  - The column path is the levels joined with `/`, after removing `*`, `^`, full/half-width spaces and newlines. Examples: `客户名称`, `客户电话/类型`, `客户电话/电话`, `客户地址/详细地址`, `添加联系人/联系电话/电话`, `添加联系人/地址/详细地址`.
  - Lookup is **by path, never by index**. Duplicate leaf names such as `邮箱` are disambiguated by their prefix.
- **Format detection by headers.**
  - The path set contains `前负责人` or `公海退回时间` → format B `pool`.
  - Otherwise it contains `负责人` and `分配时间` → format A `mine`.
  - Otherwise the file is rejected with `unsupportedFormat`.
- **Rows.**
  - Data starts after the header block.
  - A row whose cells are all blank after trim is skipped and counted; this covers the thousands of trailing empty rows.
  - A row with an empty `客户名称` but other content is a **continuation** of the previous customer: its `客户电话/*` and `添加联系人/*` cells are appended. A continuation before any customer gives warning `continuationWithoutCustomer`.
  - Caps: 50,000 rows, 200 columns and 10 MB per file; beyond these the file errors with `fileTooLarge`.
- **Cell values.** Strings are trimmed, with inner whitespace collapsed and NFKC applied. Dates may arrive as `Date`, an Excel serial or a `YYYY-MM-DD HH:mm` string, and are normalized to `YYYY-MM-DD HH:mm`. The relative text of `最后跟进时间` (一周内…) is kept verbatim.

### Normalization
- **Name key:**
  - `NFKC` → lowercase → keep only `\p{L}\p{N}`, max 190 characters;
  - names that differ only by case, spacing or punctuation therefore collide;
  - there is no legal-suffix stripping (risk of false merges; see Risks).
- **Emails.** Split on `[\s;,，；/]+`, lowercase, validate with the same rule as zod `email`. Invalid tokens trigger warning `invalidEmail` and go into the description.
- **Phones:**
  - Split on `/ ; , 、` and newlines.
  - A token is a phone only if it has at least 6 digits and digits make up at least 60% of its non-space characters. Otherwise (`Azur Roses`, `no tel No. 43`) it gets warning `nonPhoneValue` and goes to the description as "Unparsed phone value".
  - The stored value is trimmed and keeps `+`.
  - The **match key** is the last 8 digits, used only when there are at least 8 digits.
- **Website:**
  - trim; add `https://` if there is no scheme; parse with `URL`; must be `http(s)` and the host must contain a dot, otherwise warning `invalidWebsite`;
  - the **domain key** is the lowercase host without a leading `www.`;
  - generic hosts never match: the free-mail and portal list `gmail|hotmail|outlook|live|yahoo|icloud|aol|msn|qq|163|126|sina|protonmail…`.
- **Address:**
  - `详细地址` → `billing_street`. A URL inside it is removed and used as the website if the website is empty (warning `urlInAddress`).
  - A leading country name equal to the resolved country is stripped.
  - `省` → `billing_state`; `市` (or `区` when 市 is empty) → `billing_city`, and 区 is appended to the street when both are present.
- **Country.** `国家` such as `厄瓜多尔Ecuador` or `阿拉伯联合酋长国（阿联酋）United Arab Emirates` is resolved in three steps, otherwise it is `null` with warning `unknownCountry` and the raw value goes to the description:
  1. split the CJK part from the Latin part and drop parenthesized parts;
  2. look the Latin part up in an alias table (`England|Britain|UK→GB`, `Holand|Holland|Netherlands→NL`, `America|USA→US`, `Tunis→TN`, `UAE→AE`, …);
  3. otherwise do a reverse lookup of `Intl.DisplayNames` (`en` and `zh`) over every `AA..ZZ` region code (built once and memoized).

  The result is used for both `country_code` and `billing_country_code`.
- **Account type.**
  - Format B (pool) → `prospect`.
  - Format A: `渠道客户` → `distributor`; else `成交客户` → `customer`; else `prospect`.
  - In a merged group, a format A source wins over a format B source.
- **Description block.** This is data, so it is English and not i18n. Lines are kept only when their value is non-empty; the block is capped at 8000 characters with a `…(truncated)` marker:
  ```
  Imported from XBB (销帮帮) on <YYYY-MM-DD> — source: <My customers (我的客户) | Public pool (公海池)>[, Public pool (公海池)]
  XBB owner: <负责人> | Previous owner: <前负责人> | Collaborators: <协同人/前协同人>
  Status / Stage / Loss reason / Loss note / Customer type / Nature / Grade / Industry / Importance / Source / Tags / Short name
  Parent customer: <name> (<phone>)
  Created by <创建人> at <创建时间>; updated <更新时间>; last follow-up <最后跟进时间>; assigned <分配时间> | returned to pool <公海退回时间>; archived: yes
  Other phones: … | Other emails: … | Unparsed phone values: … | Unrecognized country: …
  Intro: <客户简介>
  Notes: <备注>
  ```
  **Public-pool marker (decision):** the first description line says `Public pool (公海池)`, and `type = prospect`. There is no new column: `external_ref` must stay format-independent so that a customer moving between the pool and "mine" still dedupes.
- **Contacts** (`添加联系人/*`):
  - `姓名` → `splitContactName` (from `src/lib/crm/inbound/map.ts:32`);
  - the first `手机` number → `mobile`, the first other number → `phone`, the remaining numbers go to the description;
  - the first valid email → `email`;
  - `职务` → `title`, `部门` → `department`;
  - 微信/QQ/Skype/性别/生日/爱好/级别/重要程度/决策关系/亲密度/地址/邮编/备注/负责人/协同人 → contact description lines;
  - `country_code` = the account country;
  - a contact without a name is skipped with warning `contactWithoutName`;
  - contacts are deduped within a customer by email, else by name key.

### In-file and cross-file merge (browser)
- **Order.** Customers are ordered with format A files first, then format B, in row order.
- **Grouping.** Union-find links customers that share any of: name key, email, website domain key, or phone key. A phone or email shared by **more than 3** distinct name keys is treated as non-identifying and ignored for linking (warning `sharedIdentifier`).
- **Merged record:**
  - scalars take the first non-empty value in group order;
  - phones, emails and contacts are unions (deduped);
  - the extra phones and emails go to the description;
  - the description lists every source (file and row numbers);
  - **the group's identity** is its first member: its `external_ref` is `xbb:<nameKey of first member>`, and its owner name comes from 负责人 (A) or else 前负责人 (B).

### Matching against existing CRM accounts (browser, on the context payload)
- **Priority:** `external_ref` equality → name key → email → phone key → website domain key.
- **Ambiguity.** If a key hits more than one existing account, that key is ignored for matching (warning `ambiguousMatch`). If different keys hit different accounts, the highest-priority hit wins and warning `ambiguousMatch` lists the others.
- **Default action** is `merge` (fill-empty) when matched and `create` otherwise. The admin can override per row: `create | merge | skip` (`merge` only when matched).
- **Filled-fields preview.** The preview shows the fields that would be filled. These are computed client-side from the context values; the **server recomputes them**.

### Owners
- **Distinct XBB owner names** (负责人 for A, 前负责人 for B) are auto-matched against active CRM users from the context:
  - by `NFKC lowercase no-space` equality with `fullName`;
  - else with the email local part;
  - else by equality with the full email when the cell contains an `@`.
- **Unmatched names** get a per-name user picker, defaulting to the importing admin (`me.id`). A blank owner name also maps to `me`.
- **The original name is always kept** in the description.
- **Merges into existing accounts** never change `owner_id`. New contacts on an existing account take **that account's** owner.

### Idempotency
- **The `external_ref` index** is a new partial unique index `crm_accounts_external_ref_uq on crm_accounts(external_ref) where external_ref is not null and deleted_at is null`. This is the migration's justification: re-imports, retried batches and two concurrent tabs cannot create duplicates.
- **Insert conflicts.** An insert that conflicts falls back to the fill-empty path against the holder.
- **Contacts** are not given an `external_ref` or an index. Their idempotency comes from the RPC skipping a contact whose `lower(email)` or `lower(full_name)` already exists among the live contacts of that account.

### Server
- **Permission.** A new module `setup_import` (`create` = may import), with defaults `super_admin: "full"` and `sales_manager`/`sales_rep`/`read_only: "none"`.
  - Routes also require `guard.user.visibilityScope === "all"`, otherwise 403 `scope_all_required`, because dedupe is only correct when the importer sees every account.
  - The page applies the same rule and shows `AccessDenied` / a message.
- **`GET /api/crm/import/xbb/context`:**
  - Runs `crmGuard("setup_import","create")` and the scope check, and sets `Cache-Control: no-store`.
  - Returns `{ me:{id}, users:[{id,fullName,email}] (status='active' only), entities:[{id,name}] (active), defaultEntityId, accounts:[{id,name,phone,email,website,externalRef}] , truncated:boolean }`.
  - Accounts are read with the user client: `select id,name,phone,email,website,external_ref`, `.is("deleted_at", null)`, paged by `.range()` in steps of 1000, ordered by id, capped at 20,000 rows. Beyond the cap it returns `truncated: true` and the UI shows warning `existingTruncated`.
  - No raw keys are computed server-side; the browser normalizes.
- **`POST /api/crm/import/xbb/batch`** runs these steps in order:
  1. `crmGuard("setup_import","create")` and the scope check;
  2. reject a `content-length` above 1 MB with 413;
  3. `crm_rate_limit_hit('import.xbb', 120, 300)`, returning 429 when hit;
  4. `parseBody(request, ImportBatchRequestSchema)`;
  5. check the distinct `ownerId`s with **one** `crm_users` query (`id in (…)`, `status='active'`). Any miss returns 400 `invalid_owner` with the offending `clientKey`s;
  6. if `entityId` is set, check it with one `crm_entities` query (active);
  7. `supabase.rpc("crm_import_accounts_batch", { p_rows, p_entity_id })`, then return `{ results: ImportRowResult[] }`.

  It uses `dbErrorResponse` for unexpected errors and sets `maxDuration = 60` and `dynamic = "force-dynamic"`.
- **RPC `crm_import_accounts_batch(p_rows jsonb, p_entity_id uuid) returns jsonb`** — **security invoker**, so RLS, guard, meta and audit triggers all apply. It has `set search_path = public, pg_temp`, `revoke all from public, anon`, and `grant execute to authenticated`. Steps:
  1. **Up-front checks:**
     - it starts by checking `crm_has_permission('setup_import','create')`, otherwise it raises `42501`;
     - `jsonb_array_length(p_rows) <= 25`, otherwise `22023`.
  2. **Each row is a `begin … exception when others` sub-block**, so one bad row does not abort the batch. The result is `{clientKey,status,accountId,contactsCreated,contactsSkipped,filledFields,errorCode}`. Error codes are mapped from SQLSTATE or our own `raise` codes only (`invalid_owner`, `match_not_found`, `forbidden`, `constraint`, `duplicate`, `failed`), and `sqlerrm` is never echoed.
  3. **Owner check.** The owner must be an active `crm_users` row, otherwise `invalid_owner` (defense in depth over the route check).
  4. **`merge` rows:**
     - `select … from crm_accounts where id = matchId and deleted_at is null for update`; if no row comes back (RLS hides it), the result is `match_not_found`;
     - then `update` with `col = case when col is null or btrim(col) = '' then <new> else col end`, for **only** `website, phone, email, country_code, billing_street, billing_city, billing_state, billing_postal_code, billing_country_code, description`, plus `external_ref` only when it is null and no other live account holds the value;
     - it **never** touches `name, type, owner_id, parent_account_id, segment, industry, tax_id`;
     - `filledFields` lists the columns that actually changed; the status is `updated` or `unchanged`;
     - if the account has no entity link and `p_entity_id` is set, insert it as primary.
  5. **`create` rows:**
     - `insert … on conflict (external_ref) where external_ref is not null and deleted_at is null do nothing returning id`;
     - if no id comes back, run the fill-empty path against the holder (status `updated`/`unchanged`);
     - on a real insert, link `p_entity_id` as primary (status `created`).
  6. **Contacts:**
     - insert those whose `lower(email)` or `lower(full_name)` (computed like the generated column) is not already on the account (live rows);
     - `owner_id` = the account's current `owner_id`;
     - at most 30 per row.
- **Fill-empty is enforced only in SQL.** The client payload carries values, never a "column to overwrite" flag.

### Shared contract (task 0, so tasks 1–3 run in parallel)
- **`src/lib/crm/import/contract.ts`** (zod 4, no server-only imports):
  - constants: `XBB_BATCH_MAX = 25`, `XBB_CONTACTS_MAX = 30`, `XBB_FILES_MAX = 2`, `XBB_FILE_BYTES_MAX = 10*1024*1024`, `XBB_DESCRIPTION_MAX = 8000`, `XBB_EXTERNAL_REF_RE = /^xbb:[\p{L}\p{N}]{1,190}$/u`;
  - `ImportContactSchema {firstName?:≤120, lastName:1..120, email?:email≤254, phone?:≤60, mobile?:≤60, title?:≤120, department?:≤120, description?:≤4000}`;
  - `ImportAccountFieldsSchema {name:1..200, type: customer|prospect|distributor, countryCode?, billingCountryCode? (^[A-Z]{2}$), website?: http(s) URL ≤500, phone?:≤60, email?:email, billingStreet?:≤500, billingCity?:≤120, billingState?:≤120, billingPostalCode?:≤20, description?:≤8000}`;
  - `ImportAccountRowSchema {clientKey: ^[A-Za-z0-9_-]{1,64}$, action: create|merge, matchId: guid|null (required iff merge), externalRef, ownerId: guid, fields, contacts ≤30}`;
  - `ImportBatchRequestSchema {entityId: guid|null, rows: 1..25, unique clientKey}`;
  - types `ImportRowStatus = created|updated|unchanged|error`, `ImportErrorCode`, `ImportRowResult`, `ImportBatchResponse`, `ImportContextResponse`.
- **`src/lib/crm/import/xbb/types.ts`** (types only):
  - `XbbFormat = "mine"|"pool"`;
  - `XbbWarningCode` (the union of the warning codes in the i18n list below);
  - `ParsedXbbFile {fileName, format, dataRows, emptyRowsSkipped, continuationRows, customers: XbbCustomer[], warnings, error?}`;
  - `XbbCustomer`;
  - `PlanRow {clientKey, display: {name,country,ownerName,sources}, match: {accountId, by}|null, action, filledFieldsPreview, contactsCount, warnings, error?}`;
  - `ImportPlan {rows, counts:{customers,new,merge,inFileMerged,contacts,errors}, ownerNames:[{name, count, autoUserId|null}]}`;
  - `RunProgress`, `RunReport`.
  - It also declares the function signatures that task 2 implements and task 3 calls:
    - `readXbbWorkbook(file: File): Promise<unknown[][]>`;
    - `parseXbbSheet(rows, fileName): ParsedXbbFile`;
    - `buildImportPlan(files, ctx, now): ImportPlan`;
    - `toBatches(plan, ownerMap: Record<string,string>, overrides: Record<string,"create"|"merge"|"skip">, entityId, meId): ImportBatchRequest[]`;
    - `runImport(batches, {post, onProgress, signal}): Promise<RunReport>`;
    - `reportToCsv(plan, report): string`.
- **Wizard props:** `XbbImportWizard` takes no props (it fetches the context itself). The page renders `<XbbImportWizard />`.

### UI (`/setup/import`, client wizard)
- **Steps:** 1 Select files → 2 Review → 3 Import → 4 Result.
- **Select.**
  - Multi-file `<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple>` plus a drop zone, 1–2 files, each ≤10 MB, `.xlsx` only.
  - Selecting files lazy-loads `read-xlsx` and parses each file. The context is fetched in parallel.
  - Each file gets a card: detected format (A "My customers" / B "Public pool"), data rows, customers, continuation rows, empty rows skipped, error.
- **Review:**
  - a counts strip (customers / new / merge into existing / merged in-file / contacts / errors);
  - a company (entity) select, defaulting to `defaultEntityId`;
  - an owner-mapping panel (XBB name, customer count, auto-match badge, user select defaulting to me);
  - a preview table with filter tabs All/New/Merge/Merged in-file/Errors and 50 rows per page. Columns: name, country, owner, match (reason badge), action select, contacts, fields to fill, sources. Below `md` it becomes a card list;
  - a collapsible warnings list grouped by code with counts.
- **Import:**
  - a confirm dialog, then sequential batches of 25 with a progress bar (`batches done / total`, rows done), and Cancel (AbortController, which stops after the in-flight batch);
  - on network failure or 5xx, retry the same batch up to 2 times (safe because of the external_ref idempotency);
  - on 429, wait `Retry-After` or 10 s, up to 3 times;
  - other 4xx mark the batch rows as `error`.
- **Result:**
  - counts: created / updated / unchanged / skipped (by admin) / errors / contacts created;
  - "Download report (CSV)" with every non-`created` row (`file, rows, name, status, reason/filled fields`). The CSV is UTF-8 with BOM, and cells starting with `= + - @` or tab/CR are prefixed with `'`;
  - links to `/accounts` and "Start over".
- **General:** brand tokens only, responsive from 375px, `aria-live` on progress, and no `dangerouslySetInnerHTML`.

## Tasks
| # | Task | Agent | Files | parallel |
|---|------|-------|-------|----------|
| 0 | Contract and registration: `CRM_MODULES += "setup_import"`; `BUILTIN_MATRIX` (`super_admin` full via `row(FULL)`, others none by default fill); `contract.ts` + `xbb/types.ts` exactly as in "Shared contract"; `messages/en/dataImport.json` skeleton (`title`, `description`) + registration in `messages/en/index.ts`; `setup.modules.setup_import`, `setup.landing.hints.dataImport`; AGENTS.md Project-map row "Data import" (`src/lib/crm/import`, `src/components/crm/import`, `src/app/(crm)/setup/import`, `src/app/api/crm/import` → data: module/migration/RPC/APIs/page; objects: `src/lib/crm/import/xbb/**` except `types.ts`; ui: `src/components/crm/import`, nav) | builder-crm-data | `src/lib/crm/types.ts`, `src/lib/crm/permissions/defaults.ts`, `src/lib/crm/import/contract.ts`, `src/lib/crm/import/xbb/types.ts`, `messages/en/dataImport.json`, `messages/en/index.ts`, `messages/en/setup.json`, `AGENTS.md` | no (first) |
| 1 | Migration `supabase/migrations/20261205000000_crm_xbb_import.sql`. No begin/commit; idempotent; `set local lock_timeout='5s'`. Contents, in order: (a) **first `$json$`** `crm_add_module_permissions(matrix,'setup_import',{"super_admin":"full","sales_manager":"none","sales_rep":"none","read_only":"none"})` + a `do $$` assertion copied from the products migration; (b) a pre-flight `do $$` that raises a clear message if live `crm_accounts.external_ref` duplicates exist; (c) the partial unique index; (d) the RPC. PGlite DB test. RLS test. `context.server.ts` (paged account read, users and entities). Both routes. The page `src/app/(crm)/setup/import/page.tsx`: `requireCrmAuth()`, `can("setup_import","create")` and `user.visibilityScope==="all"` else `<AccessDenied/>`, `generateMetadata` → `nav.dataImport`, renders `<XbbImportWizard/>`. Permissions test: add `setup_import` to `without(...)` (`:53-54`) + a new `$json$` equality test. `docs/SECURITY.md` note. **Triggers security-reviewer.** | builder-crm-data | `supabase/migrations/20261205000000_crm_xbb_import.sql`, `src/lib/crm/server/__tests__/xbb-import-db.test.ts`, `tests/rls/xbb-import.test.ts`, `src/lib/crm/import/context.server.ts`, `src/app/api/crm/import/xbb/context/route.ts`, `src/app/api/crm/import/xbb/batch/route.ts`, `src/app/(crm)/setup/import/page.tsx`, `src/lib/crm/permissions/__tests__/permissions.test.ts`, `docs/SECURITY.md` | yes, after 0 |
| 2 | Browser import library (pure apart from `read-xlsx.ts`; no React, no Next, no `server-only`) + vitest with **synthetic** fixtures only. Add `read-excel-file` (dep) and `write-excel-file` (devDep) and justify both in the report. Fixture builder `__tests__/fixtures.ts`: `makeXbbRows({format, customers, trailingEmptyRows})` emits a title row, the 3 merged-style header rows (nulls where merged; format B gets the 前负责人/前协同人 offset and 公海退回时间) and the data rows. | builder-crm-objects | `package.json`, `package-lock.json`, `src/lib/crm/import/xbb/{read-xlsx,headers,parse,normalize,countries,merge,match,owners,plan,batches,runner,csv,index}.ts`, `src/lib/crm/import/xbb/__tests__/{fixtures,headers,parse,normalize,countries,merge,match,owners,plan,batches,runner,csv,read-xlsx}.test.ts` | yes, after 0 (no shared files with 1, 3) |
| 3 | Wizard UI and shell: `XbbImportWizard` + `FileSelectStep`, `FileSummaryCard`, `ReviewStep` (`ImportCounts`, `OwnerMappingPanel`, `ImportPreviewTable`, `WarningsList`), `ImportProgress`, `ImportResult`; it calls only the task-2 functions via `@/lib/crm/import/xbb` (dynamic `import()` for `read-xlsx`), `fetch` to the two routes; Setup nav leaf `{labelKey:"dataImport", href:"/setup/import", icon: FileSpreadsheet (or Upload), module:"setup_import"}` after `picklists`; navigation test; all `dataImport.*` copy; `nav.dataImport`; e2e | builder-crm-ui | `src/components/crm/import/*.tsx`, `src/lib/crm/navigation.ts`, `src/lib/crm/__tests__/navigation.test.ts`, `messages/en/dataImport.json` (all keys except the task-0 skeleton), `messages/en/nav.json`, `e2e/xbb-import.spec.ts` | yes, after 0 (until task 2 lands, stub the imported functions against the `types.ts` signatures; e2e runs after 1 + 2) |
| 4 | Apply the migration (dry run first). Confirm the assertion, `\d crm_accounts` (index), `\df+ crm_import_accounts_batch` (security invoker, grants) | orchestrator | — | after 1 + security review |
| 5 | Mirror the `dataImport`, `setup` and `nav` keys to pt-BR, es and zh-CN, and register `dataImport` in `messages/{pt-BR,es,zh-CN}/index.ts` | i18n | `messages/{pt-BR,es,zh-CN}/*` | after 1–3 |
| 6 | reviewer + **security-reviewer** (the diff touches `supabase/`, `src/app/api/**` and permissions); at most 2 fix loops | reviewer, security-reviewer | — | last |

**Shared-file check.**
- `messages/en/dataImport.json` is written by task 0 (skeleton), then only by task 3.
- `messages/en/setup.json` and `AGENTS.md` are task 0 only.
- `permissions.test.ts` is task 1 only.
- `package.json` is task 2 only.
- Tasks 1, 2 and 3 share no files.

## i18n
New/changed keys in `messages/en/` (`dataImport` is a new namespace):
- `nav.dataImport` = "Data import"
- `setup.modules.setup_import` = "Setup: Data import"
- `setup.landing.hints.dataImport` = "Import customers from XBB Excel exports"
- `dataImport.title`, `dataImport.description`
- `dataImport.steps.{select,review,import,result}`
- `dataImport.select.{label,hint,dropzone,chooseFiles,maxFiles,tooLarge,notXlsx,parsing,parseFailed,loadingContext,clear}`
- `dataImport.files.{format,formatMine,formatPool,rows,customers,continuationRows,emptyRowsSkipped,remove}`
- `dataImport.counts.{customers,new,merge,inFileMerged,contacts,errors,warnings}`
- `dataImport.company.{label,hint}`
- `dataImport.owners.{title,description,xbbName,customers,crmUser,autoMatched,unmatched,defaultMe,blankName}`
- `dataImport.preview.{title,filterAll,filterNew,filterMerge,filterMerged,filterErrors,colName,colCountry,colOwner,colMatch,colAction,colContacts,colFill,colSources,empty,pageOf,previous,next}`
- `dataImport.preview.matchBy.{externalRef,name,email,phone,domain}`
- `dataImport.preview.action.{create,merge,skip}`
- `dataImport.warnings.{title,continuationWithoutCustomer,invalidEmail,nonPhoneValue,invalidWebsite,urlInAddress,unknownCountry,contactWithoutName,sharedIdentifier,ambiguousMatch,existingTruncated,descriptionTruncated}` (ICU `{count}` where shown with counts)
- `dataImport.errors.{sheetNotFound,headerNotFound,unsupportedFormat,fileTooLarge,missingName,contextFailed,forbidden,scope_all_required,rate_limited,invalid_owner,match_not_found,invalid_entity,constraint,duplicate,failed,network,cancelled}`
- `dataImport.run.{start,confirmTitle,confirmBody,importing,progress,cancel,retrying}`
- `dataImport.result.{title,created,updated,unchanged,skipped,errors,contactsCreated,downloadCsv,startOver,viewAccounts}`

## Acceptance criteria
- [ ] **Permission.** `setup_import` exists in `CRM_MODULES` and `BUILTIN_MATRIX`, and the migration `$json$` equals the defaults (vitest). Only super_admin sees the Setup leaf and the landing card; a sales_manager gets `AccessDenied` on `/setup/import` and 403 on both routes. A role with `setup_import.create` but scope `own|team` gets 403 `scope_all_required`.
- [ ] **Migration.** It applies twice on PGlite without error. The pre-flight raises on seeded duplicate live `external_ref`s. A second live account with the same `external_ref` raises 23505, while a soft-deleted holder does not block a new one.
- [ ] **RPC (PGlite):**
  - with an admin session, `create` inserts the account, its contacts and the primary entity link, and the audit rows appear (trigger-based);
  - re-sending the identical batch returns `unchanged` and creates no rows;
  - `merge` against an account with `phone='x'` and `email=null` fills only `email`, leaves `phone`, `name`, `type` and `owner_id` untouched, and returns `filledFields:["email"]`;
  - a contact whose email or full name already exists on the account is skipped;
  - an inactive or unknown owner returns `invalid_owner` for that row only, and the other rows in the batch succeed;
  - a session without `setup_import.create` gets 42501;
  - 26 rows get 22023;
  - a `matchId` that is soft-deleted returns `match_not_found`.
- [ ] **Routes.**
  - zod rejects a bad `externalRef`, an oversized name, more than 25 rows, more than 30 contacts, duplicate `clientKey`s, and `merge` without `matchId` (400 `invalid_input`).
  - A body over 1 MB gets 413, and the rate limit returns 429.
  - The context endpoint excludes soft-deleted accounts and inactive users, and sends `no-store`.
  - No route imports `@/lib/supabase/admin` (ESLint passes).
- [ ] **Parser (vitest, synthetic):**
  - formats A and B are detected from headers even when the column offset differs, and an unknown header set gives `unsupportedFormat`;
  - 3,000 trailing empty rows are skipped and counted;
  - continuation rows append phones and contacts to the previous customer;
  - `导入文档` is chosen over the hidden sheets (adapter test with a `write-excel-file` workbook).
- [ ] **Normalization (vitest):**
  - `info@pabst.ie   plants@pabst.ie` gives 2 emails;
  - `+593 2 123 4567/099 765 4321` gives 2 phones;
  - `Azur Roses` and `no tel No. 43` become `nonPhoneValue`;
  - `www.x.com` becomes `https://www.x.com` with domain `x.com`;
  - a URL in 详细地址 moves to the website;
  - countries: `厄瓜多尔Ecuador→EC`, `英国England→GB`, `荷兰Holand→NL`, `阿拉伯联合酋长国（阿联酋）United Arab Emirates→AE`, `突尼斯Tunis→TN`, `美国America→US`, unknown gives `null` plus a warning;
  - `ACME, Ltd.` and `acme ltd` produce the same name key.
- [ ] **Merge and match (vitest):**
  - the same customer in A and B (shared phone) merges into one record with type from A, owner from A's 负责人, and both sources in the description;
  - a B-only record is `prospect` and its description starts with the public-pool line;
  - matching priority is external_ref > name > email > phone > domain;
  - an ambiguous key is ignored with a warning;
  - a gmail domain never matches;
  - the owner auto-match works by full name and by email local part, and an unmatched owner defaults to `meId`;
  - `toBatches` produces at most 25 rows per batch, omits rows with `skip` or an error, and never includes an `ownerId` outside the context users.
- [ ] **Runner and CSV (vitest, injected `post`):**
  - the runner retries a 5xx twice and then marks those rows `error`;
  - it honours 429 `Retry-After`;
  - abort stops after the in-flight batch;
  - the CSV has a BOM and escapes `=cmd`.
- [ ] **Bundle.** `read-excel-file` is referenced only by `src/lib/crm/import/xbb/read-xlsx.ts`, and that module is only reached through `await import()` (grep check in review). No real XBB file and no `D:\AI\client` path appears in the repo.
- [ ] **E2E** (`e2e/xbb-import.spec.ts`, admin): uploading a synthetic format-A workbook and a synthetic format-B workbook shows both format cards and the expected counts, importing reaches the result step, and re-importing reports 0 created. At 375 px the preview renders as cards with no horizontal page scroll.
- [ ] lint + i18n:check + test + build pass; `test:rls` passes with `tests/rls/xbb-import.test.ts`; `test:e2e` passes.

## Risks / notes
- **Security review required.** The work adds a new permission module, a migration with a unique index and a `security invoker` RPC on `crm_accounts`/`crm_contacts`, and two `/api/crm/import/**` routes. The security reviewer should check:
  - that no service role is used;
  - that the RPC cannot overwrite non-empty columns or change `owner_id` on merge;
  - that `sqlerrm` is never returned;
  - that the owner check covers inactive users;
  - that the RPC itself re-checks `setup_import` (a direct PostgREST call by a role without the module gets 42501; RLS still bounds what any caller can write);
  - the rate limit and body-size caps.
- **Untrusted xlsx in the browser:**
  - zip-bomb and huge-sheet protection comes from the file-size, row and column caps;
  - parsing happens client-side, so a malicious file only affects the admin's tab;
  - all rendering goes through React escaping;
  - the CSV export guards against formula injection.
- **Dedupe quality:**
  - the strict name key does not merge `Foo BV` with `Foo B.V. Holland`, and there is no legal-suffix stripping by design, to avoid false merges;
  - merging on phone or email can join distinct companies that share a switchboard, which is mitigated by the 8-digit minimum, the >3-names rule and the per-row preview;
  - existing-account matching ignores existing **contacts'** emails and phones (a possible follow-up).
- **The migration pre-flight** fails if production already has duplicate live `crm_accounts.external_ref` values. Today nothing in `src/` writes the account `external_ref`, so the expected count is 0. Confirm before applying (task 4).
- **`visibilityScope === "all"` requirement.** If an admin later grants `setup_import` to a manager with team scope, they still cannot import; this is intentional and is documented in the setup matrix copy (`setup.modules.setup_import`).
- **The 20,000-account context cap.** At that cap the payload is about 2–3 MB, which is acceptable for an admin-only page. Beyond it, `truncated` warns that dedupe is incomplete; a server-side key-lookup endpoint would be the follow-up.
- **Description text is English data, not UI.** It is fixed strings in `src/lib/crm/import/xbb/plan.ts`; that is by design.
- **The task-2 builder must verify** the `read-excel-file` entry-point names and its merged-cell output (null vs repeated value) against the installed version. The header forward-fill must handle both.
- **Privacy.** The source exports contain real customer PII. Builders must not copy, read into fixtures, or log real file contents; console logging of parsed rows is forbidden.
