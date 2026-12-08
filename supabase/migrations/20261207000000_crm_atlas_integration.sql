-- Oboya Atlas integration (contract in docs/ATLAS-INTEGRATION.md).
--
-- A company sent from Atlas is an ordinary account plus an opportunity in the first open stage, marked with
-- external_ref 'atlas:<CC>:<key>' and lead_source 'atlas'. No new table. This file adds only what the endpoints
-- under /api/inbound/atlas need to find duplicates and to pick an owner:
--   * the 'atlas' lead source,
--   * crm_accounts.tax_id_norm: the registration number (CNPJ, CIPC...) without punctuation, in upper case,
--   * one live opportunity per Atlas external_ref (crm_accounts already has crm_accounts_external_ref_uq),
--   * crm_atlas_similar_accounts(): accounts of one country whose name is close to a given name (pg_trgm),
--   * crm_atlas_pick_owner(): the owner chosen by the Setup assignment rules when the Atlas user has no CRM user.
--
-- Idempotent; no begin/commit (applied as one implicit transaction).

set local lock_timeout = '5s';
set local search_path = public, extensions;

insert into public.crm_picklist_values (picklist, value, label, sort_order)
values ('lead_source', 'atlas', 'Oboya Atlas', 70)
on conflict (picklist, value) do nothing;

-- "2015/123456/07", "2015 123456 07" and "201512345607" are one company; so are "11.222.333/0001-81" and "11222333000181".
alter table public.crm_accounts
  add column if not exists tax_id_norm text
  generated always as (upper(regexp_replace(coalesce(tax_id, ''), '[^A-Za-z0-9]', '', 'g'))) stored;

create index if not exists crm_accounts_tax_id_norm_idx
  on public.crm_accounts (country_code, tax_id_norm)
  where deleted_at is null and tax_id_norm <> '';

create unique index if not exists crm_opportunities_atlas_ref_uq
  on public.crm_opportunities (external_ref)
  where external_ref like 'atlas:%' and deleted_at is null;

-- ---------------------------------------------------------------------------
-- Accounts of one country whose name is similar to p_name (trigram similarity >= p_min). Used to WARN about a
-- possible duplicate; an exact match is decided on the registration number, never on this.
-- ---------------------------------------------------------------------------
create or replace function public.crm_atlas_similar_accounts(p_country text, p_name text, p_min real default 0.8)
returns table (id uuid, score real)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $$
  select a.id, similarity(a.name, p_name)::real as score
  from public.crm_accounts a
  where a.deleted_at is null
    and a.country_code::text = upper(p_country)
    and a.name % p_name
    and similarity(a.name, p_name) >= p_min
  order by score desc
  limit 10;
$$;

-- ---------------------------------------------------------------------------
-- Owner by the Setup assignment rules (country, entity, source 'atlas'); null when no rule gives one.
-- ---------------------------------------------------------------------------
create or replace function public.crm_atlas_pick_owner(p_country text, p_entity uuid)
returns uuid
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  select r.owner_id from public.crm_assign_lead_owner(p_country, p_entity, 'atlas', true) r limit 1;
$$;

revoke all on function public.crm_atlas_similar_accounts(text, text, real) from public, anon, authenticated;
revoke all on function public.crm_atlas_pick_owner(text, uuid) from public, anon, authenticated;
grant execute on function public.crm_atlas_similar_accounts(text, text, real) to service_role;
grant execute on function public.crm_atlas_pick_owner(text, uuid) to service_role;
