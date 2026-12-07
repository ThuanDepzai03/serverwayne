create table public.license_hwid_values (
  license_id uuid not null,
  hwid_hash text not null,
  hwid_encrypted text not null
    check (length(hwid_encrypted) <= 2048 and hwid_encrypted ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  updated_at timestamptz not null default statement_timestamp(),
  constraint license_hwid_values_pkey primary key (license_id, hwid_hash),
  constraint license_hwid_values_binding_fkey
    foreign key (license_id, hwid_hash)
    references public.license_hwid (license_id, hwid_hash)
    on delete cascade
);

alter table public.license_hwid_values enable row level security;
revoke all on table public.license_hwid_values from public, anon, authenticated;
grant select, insert, update, delete on table public.license_hwid_values to service_role;

create or replace function public.admin_capture_hwid_value(
  p_license_id uuid,
  p_hwid_hash text,
  p_hwid_encrypted text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved_rows integer;
begin
  if p_license_id is null
     or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$'
     or p_hwid_encrypted is null
     or length(p_hwid_encrypted) > 2048
     or p_hwid_encrypted !~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_request');
  end if;

  insert into public.license_hwid_values (license_id, hwid_hash, hwid_encrypted)
  select binding.license_id, binding.hwid_hash, p_hwid_encrypted
  from public.license_hwid as binding
  where binding.license_id = p_license_id
    and binding.hwid_hash = p_hwid_hash
  on conflict (license_id, hwid_hash) do nothing;

  get diagnostics saved_rows = row_count;
  if saved_rows = 0 then
    if not exists (
      select 1 from public.license_hwid_values
      where license_id = p_license_id and hwid_hash = p_hwid_hash
    ) then
      return jsonb_build_object('ok', false, 'reason', 'binding_not_found');
    end if;
  end if;
  return jsonb_build_object('ok', true);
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
      raw_value.hwid_encrypted,
      license.key,
      license.plan,
      license.duration_hours,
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
      'last_seen_at', last_seen_at,
      'account_email', email,
      'account_user_id', owner_user_id
    ) order by hwid_hash, key
  ), '[]'::jsonb)
  from active_bindings;
$$;

revoke all on function public.admin_capture_hwid_value(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.admin_list_hwid_bindings()
  from public, anon, authenticated;
grant execute on function public.admin_capture_hwid_value(uuid, text, text)
  to service_role;
grant execute on function public.admin_list_hwid_bindings()
  to service_role;

notify pgrst, 'reload schema';
