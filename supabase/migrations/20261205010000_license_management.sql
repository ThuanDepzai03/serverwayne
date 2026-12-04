alter table public.licenses
  drop constraint if exists licenses_plan_check,
  drop constraint if exists licenses_trial_duration,
  drop constraint if exists licenses_lifetime_duration,
  drop constraint if exists licenses_trial_activation_consistency;

alter table public.licenses
  add constraint licenses_plan_check check (plan in ('trial', 'hour', 'day', 'week', 'month', 'lifetime')),
  add constraint licenses_duration_by_plan check (
    (plan = 'lifetime' and duration_hours = 0)
    or (plan <> 'lifetime' and duration_hours > 0)
  ),
  add constraint licenses_trial_activation_consistency check (
    plan <> 'trial'
    or (activated_at is null and expires_at is null)
    or (activated_at is not null and expires_at is not null)
  );

alter table public.licenses
  add column last_seen_at timestamptz;

create table public.license_audit (
  id bigint generated always as identity primary key,
  license_key text not null references public.licenses(key) on delete cascade,
  action text not null check (action in ('created', 'activated', 'edited', 'extended', 'lifetime', 'revoked', 'hwid_reset')),
  actor text not null default 'admin',
  changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default statement_timestamp()
);

create index license_audit_key_created_idx on public.license_audit (license_key, created_at desc);
alter table public.license_audit enable row level security;
revoke all on table public.license_audit from public, anon, authenticated;
revoke all on table public.licenses from public, anon, authenticated;
grant select, insert, update on table public.licenses to service_role;
grant select, insert on table public.license_audit to service_role;
grant usage, select on sequence public.license_audit_id_seq to service_role;

create or replace function public.activate_license(p_key text, p_hwid text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
  first_activation boolean;
begin
  select * into license
  from public.licenses
  where key = p_key
  for update;

  if not found or license.revoked then
    return jsonb_build_object('valid', false);
  end if;

  if license.hwid is not null and license.hwid <> p_hwid then
    return jsonb_build_object('valid', false);
  end if;

  first_activation := license.activated_at is null;
  before_state := to_jsonb(license);

  update public.licenses
  set hwid = coalesce(hwid, p_hwid),
      activated_at = coalesce(activated_at, statement_timestamp()),
      expires_at = case
        when plan <> 'lifetime' and activated_at is null and expires_at is null
          then statement_timestamp() + make_interval(hours => duration_hours)
        else expires_at
      end
  where key = p_key
  returning * into license;

  if first_activation then
    insert into public.license_audit (license_key, action, actor, changes)
    values (p_key, 'activated', 'client', jsonb_build_object('before', before_state, 'after', to_jsonb(license)));
  end if;

  if license.expires_at is not null and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
  end if;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

create or replace function public.validate_license(p_key text, p_hwid text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  select * into license
  from public.licenses
  where key = p_key
  for update;

  if not found
     or license.revoked
     or license.hwid is distinct from p_hwid
     or (license.plan <> 'lifetime' and license.expires_at is null)
     or (license.expires_at is not null and license.expires_at <= statement_timestamp()) then
    return jsonb_build_object('valid', false);
  end if;

  update public.licenses
  set last_seen_at = statement_timestamp()
  where key = p_key
  returning * into license;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

create function public.admin_create_license(p_key text, p_plan text, p_duration_hours integer)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'lifetime')
     or (p_plan = 'lifetime' and p_duration_hours <> 0)
     or (p_plan <> 'lifetime' and (p_duration_hours is null or p_duration_hours < 1 or p_duration_hours > 876000)) then
    raise exception 'invalid license plan';
  end if;

  insert into public.licenses (key, plan, duration_hours)
  values (p_key, p_plan, p_duration_hours)
  returning * into license;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'created', jsonb_build_object('after', to_jsonb(license)));

  return to_jsonb(license);
end;
$$;

create function public.admin_list_licenses()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'key', license.key,
      'hwid', license.hwid,
      'plan', license.plan,
      'duration_hours', license.duration_hours,
      'expires_at', license.expires_at,
      'activated_at', license.activated_at,
      'last_seen_at', license.last_seen_at,
      'revoked', license.revoked,
      'created_at', license.created_at,
      'status', case
        when license.revoked then 'revoked'
        when license.activated_at is null then 'unactivated'
        when license.expires_at is not null and license.expires_at <= statement_timestamp() then 'expired'
        else 'active'
      end,
      'remaining_seconds', case
        when license.plan = 'lifetime' or license.activated_at is null or license.expires_at is null then null
        else greatest(0, floor(extract(epoch from (license.expires_at - statement_timestamp())))::bigint)
      end
    ) order by license.created_at desc
  ), '[]'::jsonb)
  from public.licenses as license;
$$;

create function public.admin_list_license_audit(p_key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(audit) order by audit.created_at desc), '[]'::jsonb)
  from public.license_audit as audit
  where audit.license_key = p_key;
$$;

create function public.admin_update_license(
  p_key text,
  p_plan text,
  p_duration_hours integer,
  p_expires_at timestamptz,
  p_revoked boolean,
  p_hwid text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  before_state := to_jsonb(license);

  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'lifetime')
     or (p_plan = 'lifetime' and p_duration_hours <> 0)
     or (p_plan <> 'lifetime' and (p_duration_hours is null or p_duration_hours < 1 or p_duration_hours > 876000))
     or (p_plan <> 'lifetime' and license.activated_at is not null and p_expires_at is null) then
    raise exception 'invalid license update';
  end if;

  update public.licenses
  set plan = p_plan,
      duration_hours = p_duration_hours,
      expires_at = case when p_plan = 'lifetime' then null else p_expires_at end,
      revoked = p_revoked,
      hwid = p_hwid
  where key = p_key
  returning * into license;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'edited', jsonb_build_object('before', before_state, 'after', to_jsonb(license)));

  return to_jsonb(license);
end;
$$;

create function public.admin_extend_license(p_key text, p_hours integer, p_base text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
  base_time timestamptz;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  if license.plan = 'lifetime' or p_hours is null or p_hours < 1 or p_hours > 876000
     or p_base not in ('now', 'expiry') then
    raise exception 'invalid license extension';
  end if;
  before_state := to_jsonb(license);

  if license.activated_at is null then
    update public.licenses
    set duration_hours = duration_hours + p_hours
    where key = p_key
    returning * into license;
  else
    base_time := case
      when p_base = 'expiry' then coalesce(license.expires_at, statement_timestamp())
      else statement_timestamp()
    end;
    update public.licenses
    set duration_hours = duration_hours + p_hours,
        expires_at = base_time + make_interval(hours => p_hours)
    where key = p_key
    returning * into license;
  end if;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'extended', jsonb_build_object(
    'before', before_state,
    'after', to_jsonb(license),
    'added_hours', p_hours,
    'base', p_base
  ));
  return to_jsonb(license);
end;
$$;

create function public.admin_set_license_lifetime(p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  before_state := to_jsonb(license);

  update public.licenses
  set plan = 'lifetime', duration_hours = 0, expires_at = null
  where key = p_key
  returning * into license;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'lifetime', jsonb_build_object('before', before_state, 'after', to_jsonb(license)));
  return to_jsonb(license);
end;
$$;

create function public.admin_revoke_license(p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  before_state := to_jsonb(license);

  update public.licenses set revoked = true where key = p_key returning * into license;
  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'revoked', jsonb_build_object('before', before_state, 'after', to_jsonb(license)));
  return to_jsonb(license);
end;
$$;

create function public.admin_reset_license_hwid(p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  before_state jsonb;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  before_state := to_jsonb(license);

  update public.licenses set hwid = null where key = p_key returning * into license;
  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'hwid_reset', jsonb_build_object('before', before_state, 'after', to_jsonb(license)));
  return to_jsonb(license);
end;
$$;

revoke all on function public.activate_license(text, text) from public, anon, authenticated;
revoke all on function public.validate_license(text, text) from public, anon, authenticated;
revoke all on function public.admin_create_license(text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_list_licenses() from public, anon, authenticated;
revoke all on function public.admin_list_license_audit(text) from public, anon, authenticated;
revoke all on function public.admin_update_license(text, text, integer, timestamptz, boolean, text) from public, anon, authenticated;
revoke all on function public.admin_extend_license(text, integer, text) from public, anon, authenticated;
revoke all on function public.admin_set_license_lifetime(text) from public, anon, authenticated;
revoke all on function public.admin_revoke_license(text) from public, anon, authenticated;
revoke all on function public.admin_reset_license_hwid(text) from public, anon, authenticated;

grant execute on function public.activate_license(text, text) to service_role;
grant execute on function public.validate_license(text, text) to service_role;
grant execute on function public.admin_create_license(text, text, integer) to service_role;
grant execute on function public.admin_list_licenses() to service_role;
grant execute on function public.admin_list_license_audit(text) to service_role;
grant execute on function public.admin_update_license(text, text, integer, timestamptz, boolean, text) to service_role;
grant execute on function public.admin_extend_license(text, integer, text) to service_role;
grant execute on function public.admin_set_license_lifetime(text) to service_role;
grant execute on function public.admin_revoke_license(text) to service_role;
grant execute on function public.admin_reset_license_hwid(text) to service_role;
