-- Products module v1 (read-only mirror of the website catalog, Contract B).
-- Rows are written only by the sync RPCs below, which only service_role may
-- execute; clients get SELECT gated by products.view.
--
-- Rule-6 exception (documented in docs/PRODUCTS-SYNC.md and AGENTS.md):
-- crm_products has created_at/updated_at but NO owner_id, created_by or
-- deleted_at. Rows are system-owned mirrors (ownership is meaningless) and are
-- never deleted: retirement is is_active=false via missing_since / website_deleted_at.
-- No audit trigger: sync volume would flood crm_audit_logs; run outcomes live
-- in crm_products_sync_state.
--
-- Idempotent; no begin/commit (applied as one implicit transaction).

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Module permission (must stay the first dollar-quoted json block in this
-- file; the permissions test reads it). The assertion raises if a system role lacks it.
-- ---------------------------------------------------------------------------
update public.crm_access_control
set matrix = public.crm_add_module_permissions(matrix, 'products', $json$
{
  "super_admin": "full",
  "sales_manager": ["view"],
  "sales_rep": ["view"],
  "read_only": ["view"]
}
$json$::jsonb)
where id;

do $$
begin
  if not exists (select 1 from public.crm_access_control where id) then
    raise exception 'crm_access_control has no matrix row; products permission not applied';
  end if;
  if exists (
    select 1
    from public.crm_roles r
    cross join public.crm_access_control ac
    where ac.id and r.system
      and r.id in ('super_admin', 'sales_manager', 'sales_rep', 'read_only')
      and (ac.matrix ? r.id or r.id = 'super_admin')
      and not coalesce((ac.matrix -> r.id) ? 'products', false)
  ) then
    raise exception 'products permission missing for a system role';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.crm_products (
  id text primary key
    check (length(id) between 1 and 200 and id ~ '^[^"\\,()[:cntrl:]]+$'),
  sku text,
  name jsonb not null check (jsonb_typeof(name) = 'object'),
  short_description jsonb not null check (jsonb_typeof(short_description) = 'object'),
  brand_id text,
  category_id text,
  subcategory_id text,
  sale_mode text not null check (sale_mode in ('stock', 'quote')),
  moq integer not null check (moq >= 1),
  prices jsonb not null default '{}' check (jsonb_typeof(prices) = 'object'),
  enabled_countries jsonb not null default '{}' check (jsonb_typeof(enabled_countries) = 'object'),
  availability jsonb not null default '{}' check (jsonb_typeof(availability) = 'object'),
  stock_status text not null check (length(stock_status) <= 32),
  stock_quantity integer,
  unlimited_stock boolean not null default true,
  color_variants jsonb not null default '[]' check (jsonb_typeof(color_variants) = 'array'),
  tags text[] not null default '{}',
  image_url text,
  website_status text not null check (length(website_status) <= 32),
  website_deleted_at timestamptz,
  website_updated_at timestamptz not null,
  missing_since timestamptz,
  last_seen_sweep_id uuid,
  is_active boolean generated always as (
    website_status = 'published' and website_deleted_at is null and missing_since is null
  ) stored,
  synced_at timestamptz not null,
  raw_payload jsonb not null check (pg_column_size(raw_payload) <= 65536),
  search_text text generated always as (
    lower(coalesce(sku, '') || ' ' || coalesce(name ->> 'en', '') || ' ' || coalesce(name ->> 'pt-BR', '')
      || ' ' || coalesce(name ->> 'es', '') || ' ' || coalesce(name ->> 'zh-CN', ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists crm_products_sku_key on public.crm_products (sku);
create index if not exists crm_products_search_trgm on public.crm_products using gin (search_text extensions.gin_trgm_ops);
create index if not exists crm_products_category_idx on public.crm_products (category_id);
create index if not exists crm_products_active_idx on public.crm_products (is_active);
create index if not exists crm_products_website_updated_idx on public.crm_products (website_updated_at);

create table if not exists public.crm_products_sync_state (
  id boolean primary key default true check (id),
  incremental_cursor text check (length(incremental_cursor) <= 700 and incremental_cursor ~ '^[A-Za-z0-9_-]+$'),
  sweep_id uuid,
  sweep_cursor text check (length(sweep_cursor) <= 700 and sweep_cursor ~ '^[A-Za-z0-9_-]+$'),
  sweep_started_at timestamptz,
  sweep_seen integer not null default 0,
  last_sweep_completed_at timestamptz,
  lock_token uuid,
  lock_expires_at timestamptz,
  current_mode text check (current_mode in ('incremental', 'full')),
  last_trigger text check (last_trigger in ('cron', 'manual')),
  last_actor uuid,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_success_at timestamptz,
  last_status text check (last_status in ('ok', 'partial', 'skipped', 'failed')),
  last_mode text check (last_mode in ('incremental', 'full')),
  last_counts jsonb check (last_counts is null or jsonb_typeof(last_counts) = 'object'),
  last_error_code text check (last_error_code in (
    'cursor_rejected', 'unauthorized', 'rate_limited', 'upstream_error', 'network',
    'invalid_response', 'lock_lost', 'db_error', 'sweep_empty')),
  last_error_status integer,
  last_error_at timestamptz,
  last_skip_samples jsonb not null default '[]' check (jsonb_typeof(last_skip_samples) = 'array'),
  retry_after_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.crm_products_sync_state (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- RLS and grants. Default privileges grant ALL to anon/authenticated, so revoke.
-- ---------------------------------------------------------------------------
alter table public.crm_products enable row level security;
alter table public.crm_products_sync_state enable row level security;

revoke all on public.crm_products from anon, authenticated;
revoke all on public.crm_products_sync_state from anon, authenticated;
-- Column-level: raw_payload, last_seen_sweep_id and the timestamps stay server-side.
grant select (
  id, sku, name, short_description, brand_id, category_id, subcategory_id, sale_mode, moq,
  prices, enabled_countries, availability, stock_status, stock_quantity, unlimited_stock,
  color_variants, tags, image_url, website_status, website_deleted_at, website_updated_at,
  missing_since, is_active, synced_at, search_text
) on public.crm_products to authenticated;

drop policy if exists crm_products_select on public.crm_products;
create policy crm_products_select on public.crm_products
  for select to authenticated
  using ((select public.crm_has_permission('products', 'view')));

-- ---------------------------------------------------------------------------
-- Sync functions (service_role only, except status)
-- ---------------------------------------------------------------------------
create or replace function public.crm_products_sync_begin(
  p_mode text, p_trigger text, p_actor uuid, p_lease_seconds integer default 120)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  st public.crm_products_sync_state%rowtype;
  v_token uuid := gen_random_uuid();
  v_mode text;
begin
  if p_mode not in ('incremental', 'full') or p_trigger not in ('cron', 'manual')
     or p_lease_seconds not between 10 and 600 then
    raise exception 'invalid sync arguments' using errcode = '22023';
  end if;

  select * into st from public.crm_products_sync_state where id for update;

  if st.lock_token is not null and st.lock_expires_at > now() then
    return jsonb_build_object('skipped', 'locked');
  end if;
  if st.retry_after_until is not null and st.retry_after_until > now() then
    return jsonb_build_object('skipped', 'retry_after', 'retryAfterUntil', st.retry_after_until);
  end if;

  if p_mode = 'full' or st.sweep_id is not null
     or st.last_sweep_completed_at is null or st.last_sweep_completed_at < now() - interval '7 days' then
    v_mode := 'full';
    if st.sweep_id is null then
      st.sweep_id := gen_random_uuid();
      st.sweep_cursor := null;
      st.sweep_seen := 0;
      st.sweep_started_at := now();
    end if;
  else
    v_mode := 'incremental';
  end if;

  update public.crm_products_sync_state set
    sweep_id = st.sweep_id, sweep_cursor = st.sweep_cursor, sweep_seen = st.sweep_seen,
    sweep_started_at = st.sweep_started_at,
    lock_token = v_token, lock_expires_at = now() + make_interval(secs => p_lease_seconds),
    current_mode = v_mode, last_trigger = p_trigger, last_actor = p_actor,
    last_started_at = now(), last_skip_samples = '[]', updated_at = now()
  where id;

  return jsonb_build_object(
    'token', v_token,
    'mode', v_mode,
    'cursor', case when v_mode = 'full' then st.sweep_cursor else st.incremental_cursor end,
    'sweepId', case when v_mode = 'full' then st.sweep_id end);
end;
$$;

create or replace function public.crm_products_sync_apply_page(
  p_token uuid, p_items jsonb, p_seen_ids text[], p_next_cursor text, p_skip_samples jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  st public.crm_products_sync_state%rowtype;
  v_in integer;
  v_seen integer := coalesce(array_length(p_seen_ids, 1), 0);
  v_upserted integer;
  v_conflicts integer;
  v_deactivated integer := 0;
  v_empty boolean := false;
  v_sweep uuid;
begin
  select * into st from public.crm_products_sync_state where id for update;
  if st.lock_token is distinct from p_token or p_token is null or st.lock_expires_at is null or st.lock_expires_at <= now() then
    raise exception 'lock_lost' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 200 then
    raise exception 'invalid items' using errcode = '22023';
  end if;
  v_in := jsonb_array_length(p_items);
  v_sweep := case when st.current_mode = 'full' then st.sweep_id end;

  -- A sku held by a different id: the holder was purged or renamed on the site.
  with incoming as (
    select i ->> 'id' as id, nullif(i ->> 'sku', '') as sku from jsonb_array_elements(p_items) i
  ), rel as (
    update public.crm_products p
    set sku = null, missing_since = coalesce(p.missing_since, now()), updated_at = now()
    from incoming n
    where n.sku is not null and p.sku = n.sku and p.id <> n.id
    returning 1
  )
  select count(*)::int into v_conflicts from rel;

  with ins as (
    insert into public.crm_products as p (
      id, sku, name, short_description, brand_id, category_id, subcategory_id, sale_mode, moq,
      prices, enabled_countries, availability, stock_status, stock_quantity, unlimited_stock,
      color_variants, tags, image_url, website_status, website_deleted_at, website_updated_at,
      synced_at, raw_payload)
    select i ->> 'id', nullif(i ->> 'sku', ''), i -> 'name', i -> 'shortDescription',
      i ->> 'brandId', nullif(i ->> 'categoryId', ''), nullif(i ->> 'subcategoryId', ''),
      i ->> 'saleMode', (i ->> 'moq')::int, i -> 'prices', i -> 'enabledCountries', i -> 'availability',
      i ->> 'stockStatus', (i ->> 'stockQuantity')::int, (i ->> 'unlimitedStock')::boolean,
      i -> 'colorVariants', array(select jsonb_array_elements_text(i -> 'tags')), nullif(i ->> 'imageUrl', ''),
      i ->> 'status', (i ->> 'deletedAt')::timestamptz, (i ->> 'updatedAt')::timestamptz,
      now(), i
    from jsonb_array_elements(p_items) i
    on conflict (id) do update set
      sku = excluded.sku, name = excluded.name, short_description = excluded.short_description,
      brand_id = excluded.brand_id, category_id = excluded.category_id,
      subcategory_id = excluded.subcategory_id, sale_mode = excluded.sale_mode, moq = excluded.moq,
      prices = excluded.prices, enabled_countries = excluded.enabled_countries,
      availability = excluded.availability, stock_status = excluded.stock_status,
      stock_quantity = excluded.stock_quantity, unlimited_stock = excluded.unlimited_stock,
      color_variants = excluded.color_variants, tags = excluded.tags, image_url = excluded.image_url,
      website_status = excluded.website_status, website_deleted_at = excluded.website_deleted_at,
      website_updated_at = excluded.website_updated_at, raw_payload = excluded.raw_payload,
      updated_at = now()
    where p.raw_payload is distinct from excluded.raw_payload or p.sku is distinct from excluded.sku
    returning 1
  )
  select count(*)::int into v_upserted from ins;

  -- Every id the page showed (valid or skipped) is "seen": it exists on the site.
  update public.crm_products
  set synced_at = now(), missing_since = null, last_seen_sweep_id = coalesce(v_sweep, last_seen_sweep_id)
  where id in (select i ->> 'id' from jsonb_array_elements(p_items) i)
     or id = any (coalesce(p_seen_ids, '{}'));

  update public.crm_products_sync_state set
    sweep_seen = case when v_sweep is null then sweep_seen else sweep_seen + v_in + v_seen end,
    last_skip_samples = (
      select coalesce(jsonb_agg(e), '[]'::jsonb)
      from (select e from jsonb_array_elements(last_skip_samples || coalesce(p_skip_samples, '[]'::jsonb)) e limit 5) x),
    updated_at = now()
  where id;

  if v_sweep is null then
    if p_next_cursor is not null then
      update public.crm_products_sync_state set incremental_cursor = p_next_cursor where id;
    end if;
  elsif p_next_cursor is not null then
    update public.crm_products_sync_state set sweep_cursor = p_next_cursor where id;
  else
    -- Last sweep page: retire what was not seen, unless the sweep saw nothing.
    select * into st from public.crm_products_sync_state where id;
    if st.sweep_seen = 0 then
      v_empty := true;
      update public.crm_products_sync_state set
        sweep_id = null, sweep_cursor = null, sweep_seen = 0, sweep_started_at = null where id;
    else
      with gone as (
        update public.crm_products set missing_since = now(), updated_at = now()
        where last_seen_sweep_id is distinct from v_sweep and missing_since is null
        returning 1
      )
      select count(*)::int into v_deactivated from gone;
      update public.crm_products_sync_state set
        incremental_cursor = coalesce(st.sweep_cursor, incremental_cursor),
        last_sweep_completed_at = now(),
        sweep_id = null, sweep_cursor = null, sweep_seen = 0, sweep_started_at = null
      where id;
    end if;
  end if;

  return jsonb_build_object(
    'upserted', v_upserted, 'unchanged', v_in - v_upserted, 'skuConflicts', v_conflicts,
    'deactivated', v_deactivated, 'sweepEmpty', v_empty);
end;
$$;

create or replace function public.crm_products_sync_finish(
  p_token uuid, p_status text, p_counts jsonb, p_error_code text, p_error_status integer,
  p_retry_after_seconds integer)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  st public.crm_products_sync_state%rowtype;
begin
  select * into st from public.crm_products_sync_state where id for update;
  if st.lock_token is distinct from p_token or p_token is null or st.lock_expires_at is null or st.lock_expires_at <= now() then
    raise exception 'lock_lost' using errcode = 'P0001';
  end if;
  if p_status not in ('ok', 'partial', 'skipped', 'failed')
     or jsonb_typeof(p_counts) is distinct from 'object' then
    raise exception 'invalid finish arguments' using errcode = '22023';
  end if;

  update public.crm_products_sync_state set
    lock_token = null, lock_expires_at = null,
    last_finished_at = now(), last_status = p_status, last_mode = current_mode, last_counts = p_counts,
    last_success_at = case when p_status = 'ok' then now() else last_success_at end,
    last_error_code = p_error_code,
    last_error_status = case when p_error_code is null then null else p_error_status end,
    last_error_at = case when p_error_code is null then last_error_at else now() end,
    retry_after_until = case
      when p_error_code = 'rate_limited' and p_retry_after_seconds is not null
        then now() + make_interval(secs => greatest(1, least(p_retry_after_seconds, 3600)))
      else null end,
    incremental_cursor = case
      when p_error_code = 'cursor_rejected' and sweep_id is null then null else incremental_cursor end,
    sweep_id = case when p_error_code = 'cursor_rejected' then null else sweep_id end,
    sweep_cursor = case when p_error_code = 'cursor_rejected' then null else sweep_cursor end,
    sweep_seen = case when p_error_code = 'cursor_rejected' then 0 else sweep_seen end,
    sweep_started_at = case when p_error_code = 'cursor_rejected' then null else sweep_started_at end,
    updated_at = now()
  where id;

  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.crm_products_sync_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  st public.crm_products_sync_state%rowtype;
  v jsonb;
begin
  if not public.crm_has_permission('products', 'view') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into st from public.crm_products_sync_state where id;
  v := jsonb_build_object(
    'lastStartedAt', st.last_started_at,
    'lastFinishedAt', st.last_finished_at,
    'lastSuccessAt', st.last_success_at,
    'lastStatus', st.last_status,
    'lastMode', st.last_mode,
    'lastCounts', st.last_counts,
    'lastSweepCompletedAt', st.last_sweep_completed_at,
    'sweepInProgress', st.sweep_id is not null,
    'running', st.lock_token is not null and st.lock_expires_at > now(),
    'retryAfterUntil', case when st.retry_after_until > now() then st.retry_after_until end);
  if public.crm_has_permission('products', 'edit') then
    v := v || jsonb_build_object('lastErrorCode', st.last_error_code, 'lastErrorStatus', st.last_error_status);
  end if;
  return v;
end;
$$;

create or replace function public.crm_product_categories()
returns table (category_id text, subcategory_id text, n integer)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select p.category_id, p.subcategory_id, count(*)::int
  from public.crm_products p
  group by p.category_id, p.subcategory_id
  order by p.category_id, p.subcategory_id;
$$;

revoke all on function public.crm_products_sync_begin(text, text, uuid, integer) from public, anon, authenticated;
revoke all on function public.crm_products_sync_apply_page(uuid, jsonb, text[], text, jsonb) from public, anon, authenticated;
revoke all on function public.crm_products_sync_finish(uuid, text, jsonb, text, integer, integer) from public, anon, authenticated;
grant execute on function public.crm_products_sync_begin(text, text, uuid, integer) to service_role;
grant execute on function public.crm_products_sync_apply_page(uuid, jsonb, text[], text, jsonb) to service_role;
grant execute on function public.crm_products_sync_finish(uuid, text, jsonb, text, integer, integer) to service_role;

revoke all on function public.crm_products_sync_status() from public, anon;
grant execute on function public.crm_products_sync_status() to authenticated, service_role;
revoke all on function public.crm_product_categories() from public, anon;
grant execute on function public.crm_product_categories() to authenticated, service_role;
