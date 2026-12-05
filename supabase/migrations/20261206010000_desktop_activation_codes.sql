create table public.desktop_activation_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  license_id uuid not null references public.licenses(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default statement_timestamp()
);

create index desktop_activation_codes_expires_at_idx
  on public.desktop_activation_codes (expires_at);
create index desktop_activation_codes_license_id_idx
  on public.desktop_activation_codes (license_id);

alter table public.desktop_activation_codes enable row level security;
revoke all on table public.desktop_activation_codes from public, anon, authenticated;
grant select, insert, update, delete on table public.desktop_activation_codes to service_role;

create function public.customer_create_desktop_activation_code(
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
  if license.revoked or license.activated_at is null
     or (license.plan <> 'lifetime'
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

create function public.exchange_desktop_activation_code(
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
     or license.activated_at is null
     or (license.plan <> 'lifetime'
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

  insert into public.license_hwid (license_id, hwid_hash)
  values (license.id, p_hwid_hash)
  on conflict (license_id, hwid_hash)
  do update set last_seen_at = statement_timestamp();

  update public.licenses
  set last_seen_at = statement_timestamp()
  where id = license.id
  returning * into license;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

create function public.validate_desktop_license(
  p_license_id uuid,
  p_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if p_license_id is null or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false);
  end if;

  select * into license
  from public.licenses
  where id = p_license_id and owner_user_id is not null
  for update;
  if not found or license.revoked or license.activated_at is null
     or (license.plan <> 'lifetime'
         and (license.expires_at is null or license.expires_at <= statement_timestamp())) then
    return jsonb_build_object('valid', false);
  end if;

  if not exists (
    select 1 from public.license_hwid
    where license_id = license.id and hwid_hash = p_hwid_hash
  ) then
    return jsonb_build_object('valid', false);
  end if;

  update public.license_hwid
  set last_seen_at = statement_timestamp()
  where license_id = license.id and hwid_hash = p_hwid_hash;
  update public.licenses
  set last_seen_at = statement_timestamp()
  where id = license.id
  returning * into license;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

revoke all on function public.customer_create_desktop_activation_code(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.exchange_desktop_activation_code(text, text) from public, anon, authenticated;
revoke all on function public.validate_desktop_license(uuid, text) from public, anon, authenticated;
grant execute on function public.customer_create_desktop_activation_code(uuid, uuid, text) to service_role;
grant execute on function public.exchange_desktop_activation_code(text, text) to service_role;
grant execute on function public.validate_desktop_license(uuid, text) to service_role;

notify pgrst, 'reload schema';
