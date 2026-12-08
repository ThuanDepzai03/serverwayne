alter table public.licenses
  add column if not exists edition text not null default 'external',
  add column if not exists duration_minutes bigint not null default 0;

update public.licenses
set duration_minutes = duration_hours::bigint * 60;

update public.licenses as license
set edition = 'internal'
from public.purchase_orders as purchase
where purchase.license_key = license.key
  and left(purchase.plan_code, 9) = 'internal_';

alter table public.licenses
  drop constraint if exists licenses_trial_duration,
  drop constraint if exists licenses_duration_by_plan,
  add constraint licenses_edition_check
    check (edition in ('external', 'internal')),
  add constraint licenses_duration_minutes_by_plan
    check (
      (plan = 'lifetime' and duration_minutes = 0)
      or (plan <> 'lifetime' and duration_minutes > 0)
    ),
  add constraint licenses_duration_hours_match_minutes
    check (duration_hours = duration_minutes / 60);

create or replace function public.sync_license_duration_minutes()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.duration_minutes = 0 and new.duration_hours > 0 then
      new.duration_minutes := new.duration_hours::bigint * 60;
    else
      new.duration_hours := new.duration_minutes / 60;
    end if;
  elsif new.plan = 'lifetime' then
    new.duration_hours := 0;
    new.duration_minutes := 0;
  elsif new.duration_minutes is distinct from old.duration_minutes then
    new.duration_hours := new.duration_minutes / 60;
  elsif new.duration_hours is distinct from old.duration_hours then
    new.duration_minutes := new.duration_hours::bigint * 60 + mod(old.duration_minutes, 60);
  end if;

  return new;
end;
$$;

drop trigger if exists sync_license_duration_minutes on public.licenses;
create trigger sync_license_duration_minutes
before insert or update on public.licenses
for each row execute function public.sync_license_duration_minutes();

create or replace function public.apply_license_minute_expiry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and old.activated_at is null
     and new.activated_at is not null
     and old.expires_at is null
     and new.plan <> 'lifetime' then
    new.expires_at := statement_timestamp() + new.duration_minutes * interval '1 minute';
  end if;
  return new;
end;
$$;

drop trigger if exists apply_license_minute_expiry on public.licenses;
create trigger apply_license_minute_expiry
before update of activated_at, expires_at on public.licenses
for each row execute function public.apply_license_minute_expiry();

create or replace function public.admin_list_licenses()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'key', license.key,
      'hwid_count', (
        select count(*) from public.license_hwid as binding where binding.license_id = license.id
      ),
      'max_hwid_count', license.max_hwid_count,
      'plan', license.plan,
      'edition', license.edition,
      'duration_hours', license.duration_hours,
      'duration_minutes', license.duration_minutes,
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

create or replace function public.admin_list_hwid_bindings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with active_bindings as (
    select
      binding.hwid_hash,
      raw_value.hwid_encrypted,
      license.key,
      license.plan,
      license.duration_hours,
      license.duration_minutes,
      binding.last_seen_at,
      license.owner_user_id,
      account.email,
      count(*) over (partition by binding.hwid_hash) as keys_on_hwid
    from public.license_hwid as binding
    join public.licenses as license on license.id = binding.license_id
    left join public.license_hwid_values as raw_value
      on raw_value.license_id = binding.license_id
      and raw_value.hwid_hash = binding.hwid_hash
    left join auth.users as account on account.id = license.owner_user_id
    where license.activated_at is not null
      and not license.revoked
      and (license.plan = 'lifetime' or license.expires_at > statement_timestamp())
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'hwid_fingerprint', left(hwid_hash, 16),
      'hwid_encrypted', hwid_encrypted,
      'keys_on_hwid', keys_on_hwid,
      'key', key,
      'plan', plan,
      'duration_hours', duration_hours,
      'duration_minutes', duration_minutes,
      'last_seen_at', last_seen_at,
      'account_email', email,
      'account_user_id', owner_user_id
    ) order by hwid_hash, key
  ), '[]'::jsonb)
  from active_bindings;
$$;

create or replace function public.admin_create_license(
  p_key text,
  p_plan text,
  p_duration_minutes integer,
  p_edition text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if   p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime')
     or p_edition not in ('external', 'internal')
     or (p_plan = 'lifetime' and p_duration_minutes <> 0)
     or (p_plan <> 'lifetime' and
       (p_duration_minutes is null or p_duration_minutes < 1 or p_duration_minutes > 52560000)) then
    raise exception 'invalid license plan';
  end if;

  insert into public.licenses (key, plan, duration_hours, duration_minutes, edition)
  values (p_key, p_plan, p_duration_minutes / 60, p_duration_minutes, p_edition)
  returning * into license;

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'created', jsonb_build_object('after', to_jsonb(license) - 'hwid'));

  return to_jsonb(license) - 'hwid';
end;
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
begin
  return public.admin_create_license(p_key, p_plan, p_duration_hours * 60, 'external');
end;
$$;

create function public.admin_update_license_minutes(
  p_key text,
  p_plan text,
  p_duration_minutes integer,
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
     or (p_plan = 'lifetime' and p_duration_minutes <> 0)
     or (p_plan <> 'lifetime' and
       (p_duration_minutes is null or p_duration_minutes < 1 or p_duration_minutes > 52560000))
     or (p_plan <> 'lifetime' and license.activated_at is not null and p_expires_at is null)
     or p_max_hwid_count is null or p_max_hwid_count < -1 then
    raise exception 'invalid license update';
  end if;

  update public.licenses
  set plan = p_plan,
      duration_hours = p_duration_minutes / 60,
      duration_minutes = p_duration_minutes,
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

create or replace function public.admin_review_purchase_order(
  p_order_id uuid,
  p_approved boolean,
  p_key text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  order_row public.purchase_orders%rowtype;
  license public.licenses%rowtype;
begin
  select * into order_row
  from public.purchase_orders
  where id = p_order_id
  for update;

  if not found then return null; end if;
  if order_row.status <> 'pending' then raise exception 'order is not pending'; end if;

  if p_approved then
    if p_key is null or length(p_key) < 24 then raise exception 'invalid license key'; end if;
    insert into public.licenses (
      key, plan, duration_hours, duration_minutes, edition, owner_user_id
    ) values (
      p_key,
      order_row.plan,
      order_row.duration_hours,
      order_row.duration_hours * 60,
      case when left(order_row.plan_code, 9) = 'internal_' then 'internal' else 'external' end,
      order_row.user_id
    )
    returning * into license;

    insert into public.license_audit (license_key, action, actor, changes)
    values (p_key, 'created', 'purchase', jsonb_build_object('order_id', order_row.id));

    update public.purchase_orders
    set status = 'approved', license_key = p_key, reviewed_at = statement_timestamp()
    where id = p_order_id
    returning * into order_row;
  else
    update public.purchase_orders
    set status = 'rejected', reviewed_at = statement_timestamp()
    where id = p_order_id
    returning * into order_row;
  end if;

  return jsonb_build_object('order', to_jsonb(order_row), 'license', to_jsonb(license));
end;
$$;

create or replace function public.client_check_license(p_key text, p_hwid text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if p_key is null or char_length(p_key) = 0 or p_hwid is null or char_length(p_hwid) = 0 then
    return jsonb_build_object('valid', false, 'error', 'invalid_request');
  end if;
  select * into license from public.licenses where key = p_key;
  if not found then return jsonb_build_object('valid', false, 'error', 'unknown_key'); end if;
  if license.revoked then return jsonb_build_object('valid', false, 'error', 'revoked'); end if;
  if license.expires_at is not null and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;
  if license.hwid is not null and license.hwid <> p_hwid then
    return jsonb_build_object('valid', false, 'error', 'hwid_mismatch');
  end if;

  update public.licenses
  set hwid = coalesce(hwid, p_hwid),
      activated_at = coalesce(activated_at, statement_timestamp()),
      expires_at = case
        when expires_at is null and plan <> 'lifetime'
          then statement_timestamp() + make_interval(hours => duration_hours)
        else expires_at
      end,
      last_seen_at = statement_timestamp()
  where key = p_key
  returning * into license;

  return jsonb_build_object(
    'valid', true,
    'license', jsonb_build_object(
      'plan', license.plan,
      'edition', license.edition,
      'expires_at', license.expires_at,
      'hwid', license.hwid,
      'activated_at', license.activated_at
    ),
    'license_id', license.id
  );
end;
$$;

create or replace function public.client_list_dlls(p_key text, p_hwid text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gate jsonb;
begin
  gate := public.client_check_license(p_key, p_hwid);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  if not exists (
    select 1 from public.licenses where key = p_key and edition = 'internal'
  ) then
    return jsonb_build_object('valid', false, 'error', 'dll_access_required');
  end if;

  return jsonb_build_object(
    'valid', true,
    'license', gate -> 'license',
    'games', '[]'::jsonb,
    'dlls', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'version', version, 'game', game,
        'description', description, 'file_name', file_name, 'storage_path', storage_path,
        'size_bytes', size_bytes, 'sha256', sha256, 'downloads', download_count, 'updated_at', updated_at
      ) order by created_at desc)
      from public.dll_assets where active and status = 'ready'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.client_register_download(p_key text, p_hwid text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gate jsonb;
  asset public.dll_assets%rowtype;
begin
  gate := public.client_check_license(p_key, p_hwid);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  if not exists (
    select 1 from public.licenses where key = p_key and edition = 'internal'
  ) then
    return jsonb_build_object('valid', false, 'error', 'dll_access_required');
  end if;

  update public.dll_assets
  set download_count = download_count + 1
  where id = p_id and active and status = 'ready'
  returning * into asset;
  if not found then return jsonb_build_object('valid', false, 'error', 'not_found'); end if;
  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

create or replace function public.client_list_dlls_for_license(
  p_license_id uuid,
  p_hwid_hash text,
  p_client_protocol integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gate jsonb;
begin
  gate := public.validate_desktop_license(p_license_id, p_hwid_hash, p_client_protocol);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  if not exists (
    select 1 from public.licenses where id = p_license_id and edition = 'internal'
  ) then
    return jsonb_build_object('valid', false, 'error', 'dll_access_required');
  end if;

  return jsonb_build_object(
    'valid', true,
    'license', gate -> 'license',
    'dlls', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'version', version, 'game', game,
        'description', description, 'file_name', file_name, 'storage_path', storage_path,
        'size_bytes', size_bytes, 'sha256', sha256, 'downloads', download_count, 'updated_at', updated_at
      ) order by created_at desc)
      from public.dll_assets where active and status = 'ready'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.client_register_download_for_license(
  p_license_id uuid,
  p_hwid_hash text,
  p_client_protocol integer,
  p_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gate jsonb;
  asset public.dll_assets%rowtype;
begin
  gate := public.validate_desktop_license(p_license_id, p_hwid_hash, p_client_protocol);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  if not exists (
    select 1 from public.licenses where id = p_license_id and edition = 'internal'
  ) then
    return jsonb_build_object('valid', false, 'error', 'dll_access_required');
  end if;

  update public.dll_assets set download_count = download_count + 1
  where id = p_id and active and status = 'ready' returning * into asset;
  if not found then return jsonb_build_object('valid', false, 'error', 'not_found'); end if;
  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

revoke all on function public.sync_license_duration_minutes() from public, anon, authenticated;
revoke all on function public.apply_license_minute_expiry() from public, anon, authenticated;
revoke all on function public.admin_create_license(text, text, integer, text) from public, anon, authenticated;
revoke all on function public.admin_create_license(text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_update_license_minutes(text, text, integer, timestamptz, boolean, integer) from public, anon, authenticated;
revoke all on function public.admin_review_purchase_order(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.client_check_license(text, text) from public, anon, authenticated;
revoke all on function public.client_list_dlls(text, text) from public, anon, authenticated;
revoke all on function public.client_register_download(text, text, uuid) from public, anon, authenticated;
revoke all on function public.client_list_dlls_for_license(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.client_register_download_for_license(uuid, text, integer, uuid) from public, anon, authenticated;

grant execute on function public.admin_create_license(text, text, integer, text) to service_role;
grant execute on function public.admin_create_license(text, text, integer) to service_role;
grant execute on function public.admin_update_license_minutes(text, text, integer, timestamptz, boolean, integer) to service_role;
grant execute on function public.admin_review_purchase_order(uuid, boolean, text) to service_role;
grant execute on function public.client_check_license(text, text) to service_role;
grant execute on function public.client_list_dlls(text, text) to service_role;
grant execute on function public.client_register_download(text, text, uuid) to service_role;
grant execute on function public.client_list_dlls_for_license(uuid, text, integer) to service_role;
grant execute on function public.client_register_download_for_license(uuid, text, integer, uuid) to service_role;

notify pgrst, 'reload schema';
