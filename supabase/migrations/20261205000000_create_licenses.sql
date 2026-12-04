create table public.licenses (
  key text primary key,
  hwid text,
  plan text not null check (plan in ('trial', 'lifetime')),
  duration_hours integer not null default 0 check (duration_hours >= 0),
  expires_at timestamptz,
  activated_at timestamptz,
  revoked boolean not null default false,
  created_at timestamptz not null default statement_timestamp(),
  constraint licenses_trial_duration check (plan <> 'trial' or duration_hours > 0),
  constraint licenses_lifetime_duration check (plan <> 'lifetime' or duration_hours = 0),
  constraint licenses_trial_activation_consistency check (
    plan <> 'trial'
    or (activated_at is null and expires_at is null)
    or (activated_at is not null and expires_at is not null)
  )
);

alter table public.licenses enable row level security;

create function public.activate_license(p_key text, p_hwid text)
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

  if not found or license.revoked then
    return jsonb_build_object('valid', false);
  end if;

  if license.hwid is not null and license.hwid <> p_hwid then
    return jsonb_build_object('valid', false);
  end if;

  update public.licenses
  set hwid = coalesce(hwid, p_hwid),
      activated_at = coalesce(activated_at, statement_timestamp()),
      expires_at = case
        when plan = 'trial' and activated_at is null and expires_at is null
          then statement_timestamp() + make_interval(hours => duration_hours)
        else expires_at
      end
  where key = p_key
  returning * into license;

  if license.expires_at is not null and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
  end if;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

create function public.validate_license(p_key text, p_hwid text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  select * into license
  from public.licenses
  where key = p_key;

  if not found
     or license.revoked
     or license.hwid is distinct from p_hwid
    or (license.plan = 'trial' and license.expires_at is null)
     or (license.expires_at is not null and license.expires_at <= statement_timestamp()) then
    return jsonb_build_object('valid', false);
  end if;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

revoke all on table public.licenses from public, anon, authenticated;
revoke all on function public.activate_license(text, text) from public, anon, authenticated;
revoke all on function public.validate_license(text, text) from public, anon, authenticated;
grant execute on function public.activate_license(text, text) to service_role;
grant execute on function public.validate_license(text, text) to service_role;