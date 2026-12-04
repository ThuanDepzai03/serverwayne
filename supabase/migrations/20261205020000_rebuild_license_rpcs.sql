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
  if p_key is null or p_hwid is null or length(p_key) = 0 or length(p_hwid) = 0 then
    return jsonb_build_object('valid', false);
  end if;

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
  if p_key is null or p_hwid is null or length(p_key) = 0 or length(p_hwid) = 0 then
    return jsonb_build_object('valid', false);
  end if;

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

revoke all on function public.activate_license(text, text) from public, anon, authenticated;
revoke all on function public.validate_license(text, text) from public, anon, authenticated;
grant execute on function public.activate_license(text, text) to service_role;
grant execute on function public.validate_license(text, text) to service_role;

notify pgrst, 'reload schema';
