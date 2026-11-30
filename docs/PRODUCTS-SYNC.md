# Products sync (website catalog -> CRM)

`/products` is a read-only mirror of the website catalog, pulled through Contract B (`Oboya_Website/docs/CRM-CATALOG-API.md`). Plan: `plans/products-catalog.md`.

## Environment (server only, never `NEXT_PUBLIC_`)

| Variable | Rules |
|---|---|
| `WEBSITE_CATALOG_URL` | full endpoint URL, `https:` (or `http://localhost` outside production), no query, hash or credentials |
| `CRM_CATALOG_SECRET` | trimmed, >= 32 characters, different from `INBOUND_LEADS_SECRET` and `CRON_SECRET`; same value on the website |
| `CRON_SECRET` | already used by the other crons |

Without the first two the sync is disabled: the page says so, the cron returns 200 `{status:"skipped",reason:"not_configured"}` and "Sync now" returns 503.
**Rotation:** set the new secret on the website and in the CRM (Vercel), redeploy both. Between the two deploys `unauthorized` errors are expected and the next run recovers.

## Contract

`GET <WEBSITE_CATALOG_URL>?limit=200[&cursor=<c>]` with `x-oboya-signature: t=<unix>,v1=<hmac>`, HMAC-SHA256 over `<t>.GET.<pathname><search>`, +-300 s window. Items and paging: see the contract doc. The CRM validates every item with zod and skips malformed ones (counted in `skipped`, issue codes only in `last_skip_samples`). `raw_payload` holds the zod-validated item (unknown fields stripped, invalid price entries dropped, images off the allowed hosts nulled), not the raw HTTP body. Images are kept only for https URLs on the `WEBSITE_CATALOG_URL` host or the Supabase storage host. Clients can select every `crm_products` column except `raw_payload`, `last_seen_sweep_id`, `created_at` and `updated_at`. Prices are kept per currency; category, subcategory and brand are raw ids until the website adds names.

## Modes

- **Incremental:** resumes from the saved `nextCursor` (`incremental_cursor`).
- **Full sweep:** reads the whole catalog from the start; a sweep in progress is resumed, not restarted. `crm_products_sync_begin` picks it when asked, when one is in progress, or when the last completed sweep is older than 7 days (so the daily cron sweeps weekly).
- A sweep retires (`missing_since = now()`, so `is_active = false`) rows it did not see, only when its last page (`nextCursor = null`) completes. An incomplete sweep deactivates nothing. A sweep that saw 0 items deactivates nothing and records `sweep_empty`; a legitimately empty catalog needs the SQL step below.
- Rows are never deleted. `is_active` = status `published` and not deleted on the site and not missing.

## Lock, budget, rate limit

- One run at a time: a 120 s lease (`lock_token`, `lock_expires_at`). `apply_page` and `finish` raise `lock_lost` for a stale token. A second run gets `skipped/locked`.
- Routes allow 60 s; the runner has a 45 s budget, starts a page only with >= 10 s left, at most 100 pages per run, then ends `partial`.
- 429: `retry_after_until = now + clamp(Retry-After, 1..3600 s)`; `begin` skips until then. Everything already applied is kept; the next run resumes.
- The cursor is saved in the same transaction as each page, so a failure re-reads only the failed page.

## Error codes (stored, never bodies, URLs or secrets)

`cursor_rejected` (400 with a cursor; cursor cleared), `unauthorized` (401: secret or clock skew), `rate_limited` (429), `upstream_error` (5xx and others), `network`, `invalid_response`, `lock_lost`, `db_error`, `sweep_empty`. The code is shown only to users with `products.edit`.

## Rule-6 exception

`crm_products` has `created_at`/`updated_at` but no `owner_id`, `created_by` or `deleted_at`: rows are system-owned mirrors written only by the sync functions (service role) and are never deleted. No audit trigger (sync volume); run outcomes are in `crm_products_sync_state`.

## Manual check

Sign with the same secret and call the endpoint (replace the placeholders; the secret never goes in shell history if you read it from a prompt):

```bash
path=/api/integrations/crm/products; q='?limit=1'; t=$(date +%s)
sig=$(printf '%s' "$t.GET.$path$q" | openssl dgst -sha256 -hmac "$CRM_CATALOG_SECRET" -hex | sed 's/^.* //')
curl -s -H "x-oboya-signature: t=$t,v1=$sig" "https://<website>$path$q"
```

## Runbook (SQL as service role)

```sql
-- reset the incremental cursor
update crm_products_sync_state set incremental_cursor = null where id;
-- force a full sweep on the next run (also abandons one in progress)
update crm_products_sync_state set sweep_id = null, sweep_cursor = null, sweep_seen = 0, last_sweep_completed_at = null where id;
-- clear a stuck lock or a 429 wait
update crm_products_sync_state set lock_token = null, lock_expires_at = null, retry_after_until = null where id;
-- legitimately empty catalog: retire everything by hand
update crm_products set missing_since = now() where missing_since is null;
```

"Sync now" needs `products.edit` (super admin by default); the Setup matrix labels it "Edit = Sync now".
