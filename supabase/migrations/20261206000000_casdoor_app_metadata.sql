-- Copies the Casdoor link into service-role-only raw_app_meta_data, derived from
-- the authoritative crm_casdoor_sessions row (never from user-editable
-- raw_user_meta_data). Revocation looks the link up by user_id and works without
-- this backfill; a missing casdoor_auth_at (set again on the next Casdoor
-- sign-in) fails toward revoked when a logout is recorded.
update auth.users u
set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb)
  || jsonb_build_object('casdoor_sub', s.sub)
from public.crm_casdoor_sessions s
where s.user_id = u.id;
