create or replace function public.customer_create_desktop_activation_code(
  p_user_id uuid,
  p_license_id uuid,
  p_code_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  activation_expires_at timestamptz;
begin
  if p_user_id is null or p_license_id is null or p_code_hash is null
     or p_code_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_request');
  end if;

  select * into license
  from public.licenses
  where id = p_license_id and owner_user_id = p_user_id
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'license_unavailable');
  end if;
  if license.revoked
     or (license.activated_at is null and license.expires_at is not null
         and license.expires_at <= statement_timestamp())
     or (license.activated_at is not null and license.plan <> 'lifetime'
         and (license.expires_at is null or license.expires_at <= statement_timestamp())) then
    return jsonb_build_object('ok', false, 'reason', 'license_inactive');
  end if;

  activation_expires_at := statement_timestamp() + interval '5 minutes';
  insert into public.desktop_activation_codes (code_hash, license_id, expires_at)
  values (p_code_hash, license.id, activation_expires_at);

  return jsonb_build_object(
    'ok', true,
    'expires_at', activation_expires_at
  );
end;
$$;

create or replace function public.exchange_desktop_activation_code_unversioned(
  p_code_hash text,
  p_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  activation public.desktop_activation_codes%rowtype;
  license public.licenses%rowtype;
  device_count integer;
  first_activation boolean;
begin
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_hwid_hash is null or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false, 'reason', 'activation_code_unavailable');
  end if;

  select * into activation
  from public.desktop_activation_codes
  where code_hash = p_code_hash
  for update;
  if not found or activation.used_at is not null
     or activation.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false, 'reason', 'activation_code_unavailable');
  end if;

  select * into license
  from public.licenses
  where id = activation.license_id
  for update;
  if not found or license.owner_user_id is null or license.revoked
     or (license.activated_at is null and license.expires_at is not null
         and license.expires_at <= statement_timestamp())
     or (license.activated_at is not null and license.plan <> 'lifetime'
         and (license.expires_at is null or license.expires_at <= statement_timestamp())) then
    return jsonb_build_object('valid', false, 'reason', 'license_inactive');
  end if;

  if not exists (
    select 1 from public.license_hwid
    where license_id = license.id and hwid_hash = p_hwid_hash
  ) then
    select count(*) into device_count
    from public.license_hwid
    where license_id = license.id;
    if license.max_hwid_count <> -1 and device_count >= license.max_hwid_count then
      return jsonb_build_object('valid', false, 'reason', 'device_limit');
    end if;
  end if;

  update public.desktop_activation_codes
  set used_at = statement_timestamp()
  where id = activation.id and used_at is null;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'activation_code_unavailable');
  end if;

  first_activation := license.activated_at is null;
  insert into public.license_hwid (license_id, hwid_hash)
  values (license.id, p_hwid_hash)
  on conflict (license_id, hwid_hash)
  do update set last_seen_at = statement_timestamp();

  update public.licenses
  set activated_at = coalesce(activated_at, statement_timestamp()),
      expires_at = case
        when plan <> 'lifetime' and activated_at is null and expires_at is null
          then statement_timestamp() + make_interval(hours => duration_hours)
        else expires_at
      end,
      last_seen_at = statement_timestamp()
  where id = license.id
  returning * into license;

  if first_activation then
    insert into public.license_audit (license_key, action, actor, changes)
    values (
      license.key,
      'activated',
      'client',
      jsonb_build_object('device_added', true, 'device_count', (
        select count(*) from public.license_hwid where license_id = license.id
      ))
    );
  end if;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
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
      license.key,
      license.plan,
      license.duration_hours,
      binding.last_seen_at,
      license.owner_user_id,
      account.email,
      count(*) over (partition by binding.hwid_hash) as keys_on_hwid
    from public.license_hwid as binding
    join public.licenses as license on license.id = binding.license_id
    left join auth.users as account on account.id = license.owner_user_id
    where license.activated_at is not null
      and not license.revoked
      and (license.plan = 'lifetime' or license.expires_at > statement_timestamp())
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'hwid_fingerprint', left(hwid_hash, 16),
      'keys_on_hwid', keys_on_hwid,
      'key', key,
      'plan', plan,
      'duration_hours', duration_hours,
      'last_seen_at', last_seen_at,
      'account_email', email,
      'account_user_id', owner_user_id
    ) order by hwid_hash, key
  ), '[]'::jsonb)
  from active_bindings;
$$;

revoke all on function public.customer_create_desktop_activation_code(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.exchange_desktop_activation_code_unversioned(text, text)
  from public, anon, authenticated;
revoke all on function public.admin_list_hwid_bindings()
  from public, anon, authenticated;
grant execute on function public.customer_create_desktop_activation_code(uuid, uuid, text)
  to service_role;
grant execute on function public.exchange_desktop_activation_code_unversioned(text, text)
  to service_role;
grant execute on function public.admin_list_hwid_bindings()
  to service_role;

notify pgrst, 'reload schema';
