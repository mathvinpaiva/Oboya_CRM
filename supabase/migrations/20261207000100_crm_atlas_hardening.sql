-- Oboya Atlas integration: hardening after review (follows 20261207000000_crm_atlas_integration.sql).
--
--   * the 'atlas:' prefix of external_ref is reserved, like 'xbb:': a user cannot set, change or clear it on an account or an opportunity,
--     so nobody can hijack an Atlas reference (a replay pointing at the wrong account) or block a send for good,
--   * one live Atlas account per registration number in a country: two sellers sending the same company at the same moment (two different
--     Atlas references) cannot both succeed,
--   * crm_atlas_pick_owner() answers only when a Setup assignment RULE matches (not the inbound fallback owner), so an unknown seller gets
--     422 no_owner instead of a record owned by whoever the fallback picks; the round-robin cursor moves only when a rule gave the owner.
--
-- Idempotent; no begin/commit (applied as one implicit transaction).

set local lock_timeout = '5s';
set local search_path = public, extensions;

create or replace function public.crm_atlas_ref_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- migrations, the service role (the Atlas endpoints) and the SQL editor are privileged sessions and pass
  if public.crm_is_privileged_session() then
    return NEW;
  end if;
  if (NEW.external_ref ilike 'atlas:%' and (TG_OP = 'INSERT' or NEW.external_ref is distinct from OLD.external_ref))
     or (TG_OP = 'UPDATE' and OLD.external_ref ilike 'atlas:%' and NEW.external_ref is distinct from OLD.external_ref) then
    raise exception 'Reserved external_ref' using errcode = '42501';
  end if;
  return NEW;
end;
$$;
revoke all on function public.crm_atlas_ref_guard() from public, anon, authenticated;

drop trigger if exists crm_accounts_atlas_ref_guard on public.crm_accounts;
create trigger crm_accounts_atlas_ref_guard
before insert or update on public.crm_accounts
for each row execute function public.crm_atlas_ref_guard();

drop trigger if exists crm_opportunities_atlas_ref_guard on public.crm_opportunities;
create trigger crm_opportunities_atlas_ref_guard
before insert or update on public.crm_opportunities
for each row execute function public.crm_atlas_ref_guard();

create unique index if not exists crm_accounts_atlas_tax_uq
  on public.crm_accounts (country_code, tax_id_norm)
  where deleted_at is null and external_ref like 'atlas:%' and tax_id_norm <> '';

create or replace function public.crm_atlas_pick_owner(p_country text, p_entity uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_probe record;
  v_owner uuid;
begin
  -- first without moving any cursor: is there a rule for this country, entity and source?
  select * into v_probe from public.crm_assign_lead_owner(p_country, p_entity, 'atlas', false) limit 1;
  if v_probe.rule_id is null then
    return null; -- only the inbound fallback would answer: not an owner chosen for Atlas
  end if;
  select r.owner_id into v_owner from public.crm_assign_lead_owner(p_country, p_entity, 'atlas', true) r limit 1;
  return v_owner;
end;
$$;

revoke all on function public.crm_atlas_pick_owner(text, uuid) from public, anon, authenticated;
grant execute on function public.crm_atlas_pick_owner(text, uuid) to service_role;
