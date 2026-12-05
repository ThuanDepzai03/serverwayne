alter table public.licenses
  drop constraint if exists licenses_plan_check,
  drop constraint if exists licenses_duration_by_plan;

alter table public.licenses
  add constraint licenses_plan_check
    check (plan in ('trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime')),
  add constraint licenses_duration_by_plan
    check (
      (plan = 'lifetime' and duration_hours = 0)
      or (plan <> 'lifetime' and duration_hours > 0)
    );

create table if not exists public.lifetime_conversion_campaigns (
  campaign_id text primary key,
  duration_hours integer not null check (duration_hours = 8760),
  created_at timestamptz not null default statement_timestamp()
);

create table if not exists public.lifetime_conversion_targets (
  license_id uuid primary key references public.licenses(id) on delete cascade,
  duration_hours integer not null check (duration_hours = 8760),
  started_at timestamptz,
  expires_at timestamptz,
  conversion_exempt boolean not null default false,
  created_at timestamptz not null default statement_timestamp(),
  constraint lifetime_conversion_target_state check (
    (started_at is null and expires_at is null)
    or (started_at is not null and expires_at is not null)
  )
);

alter table public.lifetime_conversion_targets
  add column if not exists conversion_exempt boolean not null default false;

alter table public.lifetime_conversion_campaigns enable row level security;
alter table public.lifetime_conversion_targets enable row level security;
revoke all on table public.lifetime_conversion_campaigns from public, anon, authenticated;
revoke all on table public.lifetime_conversion_targets from public, anon, authenticated;
grant select, insert on table public.lifetime_conversion_campaigns to service_role;
grant select, insert, update on table public.lifetime_conversion_targets to service_role;

do $$
declare
  inserted_count integer;
begin
  insert into public.lifetime_conversion_campaigns (campaign_id, duration_hours)
  values ('legacy-lifetime-to-year-2026-12', 8760)
  on conflict (campaign_id) do nothing;
  get diagnostics inserted_count = row_count;

  if inserted_count = 1 then
    insert into public.lifetime_conversion_targets (license_id, duration_hours)
    select id, 8760
    from public.licenses
    where plan = 'lifetime'
    on conflict (license_id) do nothing;
  end if;
end;
$$;

do $$
begin
  if to_regprocedure('public.activate_license(text,text)') is not null
     and to_regprocedure('public.activate_license_unversioned(text,text)') is null then
    execute 'alter function public.activate_license(text,text) rename to activate_license_unversioned';
  end if;
  if to_regprocedure('public.validate_license(text,text)') is not null
     and to_regprocedure('public.validate_license_unversioned(text,text)') is null then
    execute 'alter function public.validate_license(text,text) rename to validate_license_unversioned';
  end if;
  if to_regprocedure('public.activate_account_license(uuid,uuid,text)') is not null
     and to_regprocedure('public.activate_account_license_unversioned(uuid,uuid,text)') is null then
    execute 'alter function public.activate_account_license(uuid,uuid,text) rename to activate_account_license_unversioned';
  end if;
  if to_regprocedure('public.validate_account_license(uuid,uuid,text)') is not null
     and to_regprocedure('public.validate_account_license_unversioned(uuid,uuid,text)') is null then
    execute 'alter function public.validate_account_license(uuid,uuid,text) rename to validate_account_license_unversioned';
  end if;
  if to_regprocedure('public.exchange_desktop_activation_code(text,text)') is not null
     and to_regprocedure('public.exchange_desktop_activation_code_unversioned(text,text)') is null then
    execute 'alter function public.exchange_desktop_activation_code(text,text) rename to exchange_desktop_activation_code_unversioned';
  end if;
  if to_regprocedure('public.validate_desktop_license(uuid,text)') is not null
     and to_regprocedure('public.validate_desktop_license_unversioned(uuid,text)') is null then
    execute 'alter function public.validate_desktop_license(uuid,text) rename to validate_desktop_license_unversioned';
  end if;
end;
$$;

create or replace function public.prepare_lifetime_client(
  p_license_id uuid,
  p_client_protocol integer,
  p_start_conversion boolean
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  target public.lifetime_conversion_targets%rowtype;
  before_state jsonb;
  new_expiry timestamptz;
begin
  select * into license
  from public.licenses
  where id = p_license_id
  for update;
  if not found then return true; end if;
  if license.revoked then return true; end if;

  select * into target
  from public.lifetime_conversion_targets
  where license_id = p_license_id
  for update;
  if not found then return true; end if;
  if p_client_protocol is distinct from 2 then return false; end if;
  if target.conversion_exempt then return true; end if;
  if not p_start_conversion then return true; end if;

  if target.started_at is null then
    if license.plan = 'lifetime' then
      before_state := to_jsonb(license) - 'hwid';
      new_expiry := statement_timestamp() + make_interval(hours => target.duration_hours);
      update public.licenses
      set plan = 'year',
          duration_hours = target.duration_hours,
          activated_at = coalesce(activated_at, statement_timestamp()),
          expires_at = new_expiry,
          last_seen_at = statement_timestamp()
      where id = p_license_id
      returning * into license;

      insert into public.license_audit (license_key, action, actor, changes)
      values (
        license.key,
        'lifetime_conversion_started',
        'client_protocol_2',
        jsonb_build_object(
          'before', before_state,
          'after', to_jsonb(license) - 'hwid',
          'duration_hours', target.duration_hours
        )
      );
    else
      new_expiry := license.expires_at;
    end if;

    update public.lifetime_conversion_targets
    set started_at = statement_timestamp(),
        expires_at = new_expiry
    where license_id = p_license_id;
  elsif license.plan = 'lifetime' then
    if target.expires_at is null then return false; end if;
    update public.licenses
    set plan = 'year',
        duration_hours = target.duration_hours,
        expires_at = target.expires_at
    where id = p_license_id;
  end if;

  return true;
end;
$$;

create or replace function public.activate_license(
  p_key text,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license_id uuid;
begin
  select id into license_id from public.licenses where key = p_key;
  if license_id is not null
     and not public.prepare_lifetime_client(license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;
  return public.activate_license_unversioned(p_key, p_hwid_hash);
end;
$$;

create or replace function public.activate_license(p_key text, p_hwid_hash text)
returns jsonb
language sql
set search_path = ''
as $$
  select public.activate_license(p_key, p_hwid_hash, 1);
$$;

create or replace function public.validate_license(
  p_key text,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license_id uuid;
  result jsonb;
  license_data jsonb;
begin
  select license.id into license_id
  from public.licenses as license
  where license.key = p_key
    and not license.revoked
    and exists (
      select 1 from public.license_hwid as binding
      where binding.license_id = license.id and binding.hwid_hash = p_hwid_hash
    );

  if license_id is not null
     and not public.prepare_lifetime_client(license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;

  result := public.validate_license_unversioned(p_key, p_hwid_hash);
  if result ->> 'valid' is distinct from 'true' or license_id is null then
    return result;
  end if;

  if not public.prepare_lifetime_client(license_id, p_client_protocol, true) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;
  select to_jsonb(license) into license_data
  from public.licenses as license
  where license.id = license_id;

  return jsonb_set(result, '{license}', license_data, true);
end;
$$;

create or replace function public.validate_license(p_key text, p_hwid_hash text)
returns jsonb
language sql
set search_path = ''
as $$
  select public.validate_license(p_key, p_hwid_hash, 1);
$$;

create or replace function public.activate_account_license(
  p_user_id uuid,
  p_license_id uuid,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.licenses
    where id = p_license_id and owner_user_id = p_user_id
  ) and not public.prepare_lifetime_client(p_license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;
  return public.activate_account_license_unversioned(p_user_id, p_license_id, p_hwid_hash);
end;
$$;

create or replace function public.activate_account_license(
  p_user_id uuid,
  p_license_id uuid,
  p_hwid_hash text
)
returns jsonb
language sql
set search_path = ''
as $$
  select public.activate_account_license(p_user_id, p_license_id, p_hwid_hash, 1);
$$;

create or replace function public.validate_account_license(
  p_user_id uuid,
  p_license_id uuid,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  result jsonb;
  license_data jsonb;
begin
  if exists (
    select 1
    from public.licenses as license
    where license.id = p_license_id
      and license.owner_user_id = p_user_id
      and exists (
        select 1 from public.license_hwid as binding
        where binding.license_id = license.id and binding.hwid_hash = p_hwid_hash
      )
  ) and not public.prepare_lifetime_client(p_license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;

  result := public.validate_account_license_unversioned(p_user_id, p_license_id, p_hwid_hash);
  if result ->> 'valid' is distinct from 'true' then return result; end if;

  if not public.prepare_lifetime_client(p_license_id, p_client_protocol, true) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;
  select to_jsonb(license) into license_data
  from public.licenses as license
  where license.id = p_license_id;

  return jsonb_set(result, '{license}', license_data, true);
end;
$$;

create or replace function public.validate_account_license(
  p_user_id uuid,
  p_license_id uuid,
  p_hwid_hash text
)
returns jsonb
language sql
set search_path = ''
as $$
  select public.validate_account_license(p_user_id, p_license_id, p_hwid_hash, 1);
$$;

create or replace function public.exchange_desktop_activation_code(
  p_code_hash text,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license_id uuid;
begin
  select activation.license_id into license_id
  from public.desktop_activation_codes as activation
  where activation.code_hash = p_code_hash
    and activation.used_at is null
    and activation.expires_at > statement_timestamp();

  if license_id is not null
     and not public.prepare_lifetime_client(license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'reason', 'client_update_required');
  end if;
  return public.exchange_desktop_activation_code_unversioned(p_code_hash, p_hwid_hash);
end;
$$;

create or replace function public.exchange_desktop_activation_code(p_code_hash text, p_hwid_hash text)
returns jsonb
language sql
set search_path = ''
as $$
  select public.exchange_desktop_activation_code(p_code_hash, p_hwid_hash, 1);
$$;

create or replace function public.validate_desktop_license(
  p_license_id uuid,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  result jsonb;
  license_data jsonb;
begin
  if exists (
    select 1
    from public.licenses as license
    where license.id = p_license_id
      and license.owner_user_id is not null
      and not license.revoked
      and exists (
        select 1 from public.license_hwid as binding
        where binding.license_id = license.id and binding.hwid_hash = p_hwid_hash
      )
  ) and not public.prepare_lifetime_client(p_license_id, p_client_protocol, false) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;

  result := public.validate_desktop_license_unversioned(p_license_id, p_hwid_hash);
  if result ->> 'valid' is distinct from 'true' then return result; end if;

  if not public.prepare_lifetime_client(p_license_id, p_client_protocol, true) then
    return jsonb_build_object('valid', false, 'error', 'client_update_required');
  end if;
  select to_jsonb(license) into license_data
  from public.licenses as license
  where license.id = p_license_id;

  return jsonb_set(result, '{license}', license_data, true);
end;
$$;

create or replace function public.validate_desktop_license(
  p_license_id uuid,
  p_hwid_hash text
)
returns jsonb
language sql
set search_path = ''
as $$
  select public.validate_desktop_license(p_license_id, p_hwid_hash, 1);
$$;

create or replace function public.admin_create_license(
  p_key text,
  p_plan text,
  p_duration_hours integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime')
     or (p_plan = 'lifetime' and p_duration_hours <> 0)
     or (p_plan <> 'lifetime' and (p_duration_hours is null or p_duration_hours < 1 or p_duration_hours > 876000)) then
    raise exception 'invalid license plan';
  end if;

  insert into public.licenses (key, plan, duration_hours)
  values (p_key, p_plan, p_duration_hours)
  returning * into license;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'created', jsonb_build_object('after', to_jsonb(license) - 'hwid'));

  return to_jsonb(license) - 'hwid';
end;
$$;

create or replace function public.admin_update_license(
  p_key text,
  p_plan text,
  p_duration_hours integer,
  p_expires_at timestamptz,
  p_revoked boolean,
  p_max_hwid_count integer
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

  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime')
     or (p_plan = 'lifetime' and p_duration_hours <> 0)
     or (p_plan <> 'lifetime' and (p_duration_hours is null or p_duration_hours < 1 or p_duration_hours > 876000))
     or (p_plan <> 'lifetime' and license.activated_at is not null and p_expires_at is null)
     or p_max_hwid_count is null or p_max_hwid_count < -1 then
    raise exception 'invalid license update';
  end if;

  update public.licenses
  set plan = p_plan,
      duration_hours = p_duration_hours,
      expires_at = case when p_plan = 'lifetime' then null else p_expires_at end,
      revoked = p_revoked,
      max_hwid_count = p_max_hwid_count
  where key = p_key
  returning * into license;

  update public.lifetime_conversion_targets
  set conversion_exempt = true
  where license_id = license.id;

  insert into public.license_audit (license_key, action, changes)
  values (
    p_key,
    'edited',
    jsonb_build_object(
      'before', before_state - 'hwid',
      'after', to_jsonb(license) - 'hwid',
      'max_hwid_count', p_max_hwid_count
    )
  );

  return to_jsonb(license) - 'hwid';
end;
$$;

create or replace function public.admin_set_license_lifetime(p_key text)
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
  before_state := to_jsonb(license) - 'hwid';

  update public.licenses
  set plan = 'lifetime', duration_hours = 0, expires_at = null
  where key = p_key
  returning * into license;

  update public.lifetime_conversion_targets
  set conversion_exempt = true
  where license_id = license.id;

  insert into public.license_audit (license_key, action, changes)
  values (
    p_key,
    'lifetime',
    jsonb_build_object('before', before_state, 'after', to_jsonb(license) - 'hwid')
  );
  return to_jsonb(license) - 'hwid';
end;
$$;

revoke all on function public.activate_license_unversioned(text, text) from public, anon, authenticated;
revoke all on function public.validate_license_unversioned(text, text) from public, anon, authenticated;
revoke all on function public.activate_account_license_unversioned(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.validate_account_license_unversioned(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.exchange_desktop_activation_code_unversioned(text, text) from public, anon, authenticated;
revoke all on function public.validate_desktop_license_unversioned(uuid, text) from public, anon, authenticated;

revoke all on function public.prepare_lifetime_client(uuid, integer, boolean) from public, anon, authenticated;
revoke all on function public.activate_license(text, text) from public, anon, authenticated;
revoke all on function public.activate_license(text, text, integer) from public, anon, authenticated;
revoke all on function public.validate_license(text, text) from public, anon, authenticated;
revoke all on function public.validate_license(text, text, integer) from public, anon, authenticated;
revoke all on function public.activate_account_license(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.activate_account_license(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.validate_account_license(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.validate_account_license(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.exchange_desktop_activation_code(text, text) from public, anon, authenticated;
revoke all on function public.exchange_desktop_activation_code(text, text, integer) from public, anon, authenticated;
revoke all on function public.validate_desktop_license(uuid, text) from public, anon, authenticated;
revoke all on function public.validate_desktop_license(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.admin_create_license(text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_update_license(text, text, integer, timestamptz, boolean, integer) from public, anon, authenticated;
revoke all on function public.admin_set_license_lifetime(text) from public, anon, authenticated;

grant execute on function public.activate_license_unversioned(text, text) to service_role;
grant execute on function public.validate_license_unversioned(text, text) to service_role;
grant execute on function public.activate_account_license_unversioned(uuid, uuid, text) to service_role;
grant execute on function public.validate_account_license_unversioned(uuid, uuid, text) to service_role;
grant execute on function public.exchange_desktop_activation_code_unversioned(text, text) to service_role;
grant execute on function public.validate_desktop_license_unversioned(uuid, text) to service_role;
grant execute on function public.prepare_lifetime_client(uuid, integer, boolean) to service_role;
grant execute on function public.activate_license(text, text) to service_role;
grant execute on function public.activate_license(text, text, integer) to service_role;
grant execute on function public.validate_license(text, text) to service_role;
grant execute on function public.validate_license(text, text, integer) to service_role;
grant execute on function public.activate_account_license(uuid, uuid, text) to service_role;
grant execute on function public.activate_account_license(uuid, uuid, text, integer) to service_role;
grant execute on function public.validate_account_license(uuid, uuid, text) to service_role;
grant execute on function public.validate_account_license(uuid, uuid, text, integer) to service_role;
grant execute on function public.exchange_desktop_activation_code(text, text) to service_role;
grant execute on function public.exchange_desktop_activation_code(text, text, integer) to service_role;
grant execute on function public.validate_desktop_license(uuid, text) to service_role;
grant execute on function public.validate_desktop_license(uuid, text, integer) to service_role;
grant execute on function public.admin_create_license(text, text, integer) to service_role;
grant execute on function public.admin_update_license(text, text, integer, timestamptz, boolean, integer) to service_role;
grant execute on function public.admin_set_license_lifetime(text) to service_role;

notify pgrst, 'reload schema';
