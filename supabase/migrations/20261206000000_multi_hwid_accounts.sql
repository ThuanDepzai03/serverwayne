alter table public.licenses
  add column id uuid not null default gen_random_uuid(),
  add column max_hwid_count integer not null default -1
    check (max_hwid_count >= -1);

create unique index licenses_id_unique on public.licenses (id);
create index licenses_expires_at_idx on public.licenses (expires_at);

create table public.license_hwid (
  id bigint generated always as identity primary key,
  license_id uuid not null references public.licenses(id) on delete cascade,
  hwid_hash text not null check (hwid_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default statement_timestamp(),
  last_seen_at timestamptz not null default statement_timestamp(),
  constraint license_hwid_license_hash_unique unique (license_id, hwid_hash)
);

create index license_hwid_hash_idx on public.license_hwid (hwid_hash);
create index license_hwid_license_idx on public.license_hwid (license_id);
alter table public.license_hwid enable row level security;
revoke all on table public.license_hwid from public, anon, authenticated;
grant select, insert, update, delete on table public.license_hwid to service_role;
grant usage, select on sequence public.license_hwid_id_seq to service_role;
grant update on table public.trial_entitlements, public.share_claims to service_role;

alter table public.share_links
  add column owner_key_id uuid references public.licenses(id) on delete cascade,
  add column owner_hwid_hash text
    check (owner_hwid_hash is null or owner_hwid_hash ~ '^[0-9a-f]{64}$');

alter table public.share_claims
  add column claimer_key_id uuid references public.licenses(id) on delete cascade;

update public.share_links as share
set owner_key_id = license.id
from public.licenses as license
where license.key = share.owner_license_key;

update public.share_claims as claim
set claimer_key_id = license.id
from public.licenses as license
where license.key = claim.claimer_license_key;

alter table public.share_links alter column owner_key_id set not null;
alter table public.share_claims alter column claimer_key_id set not null;

create unique index share_claims_link_claimer_key_unique
  on public.share_claims (share_link_id, claimer_key_id);

update public.license_audit
set changes =
  (changes - 'before' - 'after' - 'hwid')
  || case when jsonb_typeof(changes -> 'before') = 'object'
       then jsonb_build_object('before', (changes -> 'before') - 'hwid')
       else '{}'::jsonb end
  || case when jsonb_typeof(changes -> 'after') = 'object'
       then jsonb_build_object('after', (changes -> 'after') - 'hwid')
       else '{}'::jsonb end
where changes ? 'hwid'
   or (jsonb_typeof(changes -> 'before') = 'object' and changes -> 'before' ? 'hwid')
   or (jsonb_typeof(changes -> 'after') = 'object' and changes -> 'after' ? 'hwid');

drop function public.activate_license(text, text);
create function public.activate_license(p_key text, p_hwid_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  first_activation boolean;
  device_count integer;
begin
  if p_key is null or length(p_key) = 0 or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false);
  end if;

  select * into license
  from public.licenses
  where key = p_key
  for update;
  if not found or license.revoked or license.owner_user_id is not null then
    return jsonb_build_object('valid', false);
  end if;

  if license.activated_at is not null and license.expires_at is not null
     and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
  end if;

  if not exists (
    select 1 from public.license_hwid
    where license_id = license.id and hwid_hash = p_hwid_hash
  ) then
    select count(*) into device_count
    from public.license_hwid
    where license_id = license.id;
    if license.max_hwid_count <> -1 and device_count >= license.max_hwid_count then
      return jsonb_build_object('valid', false);
    end if;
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

  if license.plan <> 'lifetime' and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
  end if;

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

drop function public.validate_license(text, text);
create function public.validate_license(p_key text, p_hwid_hash text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  if p_key is null or length(p_key) = 0 or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false);
  end if;

  select * into license
  from public.licenses
  where key = p_key
    and owner_user_id is null
    and not revoked
    and (plan = 'lifetime' or expires_at > statement_timestamp())
    and exists (
      select 1 from public.license_hwid
      where license_id = licenses.id and hwid_hash = p_hwid_hash
    )
  for update;
  if not found then return jsonb_build_object('valid', false); end if;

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

create function public.activate_account_license(
  p_user_id uuid,
  p_license_id uuid,
  p_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  device_count integer;
begin
  if p_user_id is null or p_license_id is null or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false);
  end if;

  select * into license
  from public.licenses
  where id = p_license_id and owner_user_id = p_user_id
  for update;
  if not found or license.revoked then return jsonb_build_object('valid', false); end if;
  if license.activated_at is not null and license.expires_at is not null
     and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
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

  if license.plan <> 'lifetime' and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false);
  end if;

  return jsonb_build_object('valid', true, 'license', to_jsonb(license));
end;
$$;

create function public.validate_account_license(
  p_user_id uuid,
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
  if p_user_id is null or p_license_id is null or p_hwid_hash is null
     or p_hwid_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('valid', false);
  end if;

  select * into license
  from public.licenses
  where id = p_license_id
    and owner_user_id = p_user_id
    and not revoked
    and (plan = 'lifetime' or expires_at > statement_timestamp())
    and exists (
      select 1 from public.license_hwid
      where license_id = licenses.id and hwid_hash = p_hwid_hash
    )
  for update;
  if not found then return jsonb_build_object('valid', false); end if;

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

drop function public.admin_list_licenses();
create function public.admin_list_licenses()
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

drop function public.admin_update_license(text, text, integer, timestamptz, boolean, text);
create function public.admin_update_license(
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
  before_state := to_jsonb(license) - 'hwid';

  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'lifetime')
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

  insert into public.license_audit (license_key, action, changes)
  values (
    p_key,
    'edited',
    jsonb_build_object(
      'before', before_state,
      'after', to_jsonb(license) - 'hwid',
      'max_hwid_count', p_max_hwid_count
    )
  );
  return to_jsonb(license) - 'hwid';
end;
$$;

create or replace function public.admin_reset_license_hwid(p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  removed_count integer;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;

  delete from public.license_hwid where license_id = license.id;
  get diagnostics removed_count = row_count;

  insert into public.license_audit (license_key, action, changes)
  values (
    p_key,
    'hwid_reset',
    jsonb_build_object('removed_device_count', removed_count)
  );
  return jsonb_build_object(
    'key', license.key,
    'hwid_count', 0,
    'max_hwid_count', license.max_hwid_count
  );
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
  values (p_key, 'created', jsonb_build_object('after', to_jsonb(license) - 'hwid'));

  return to_jsonb(license) - 'hwid';
end;
$$;

create or replace function public.admin_extend_license(p_key text, p_hours integer, p_base text)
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
  before_state := to_jsonb(license) - 'hwid';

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
    'after', to_jsonb(license) - 'hwid',
    'added_hours', p_hours,
    'base', p_base
  ));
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

  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'lifetime', jsonb_build_object(
    'before', before_state,
    'after', to_jsonb(license) - 'hwid'
  ));
  return to_jsonb(license) - 'hwid';
end;
$$;

create or replace function public.admin_revoke_license(p_key text)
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

  update public.licenses set revoked = true where key = p_key returning * into license;
  insert into public.license_audit (license_key, action, changes)
  values (p_key, 'revoked', jsonb_build_object(
    'before', before_state,
    'after', to_jsonb(license) - 'hwid'
  ));
  return to_jsonb(license) - 'hwid';
end;
$$;

drop function public.create_or_get_trial(text, text, text);
create function public.create_or_get_trial(
  p_key text,
  p_hwid_hash text,
  p_legacy_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  existing_license public.licenses%rowtype;
begin
  if p_key is null or length(p_key) < 24
     or p_hwid_hash is null or p_hwid_hash !~ '^[0-9a-f]{64}$'
     or p_legacy_hwid_hash is null or p_legacy_hwid_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid trial request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_hwid_hash, 0));
  select license.* into existing_license
  from public.trial_entitlements as entitlement
  join public.licenses as license on license.key = entitlement.license_key
  where entitlement.hwid_hash in (p_hwid_hash, p_legacy_hwid_hash)
  for update of license;

  if found then
    update public.trial_entitlements
    set hwid_hash = p_hwid_hash
    where license_key = existing_license.key
      and hwid_hash <> p_hwid_hash;
    insert into public.license_hwid (license_id, hwid_hash)
    values (existing_license.id, p_hwid_hash)
    on conflict (license_id, hwid_hash)
    do update set last_seen_at = statement_timestamp();
    return to_jsonb(existing_license);
  end if;

  insert into public.licenses (
    key, plan, duration_hours, activated_at, expires_at
  ) values (
    p_key, 'trial', 72, statement_timestamp(), statement_timestamp() + interval '3 days'
  )
  returning * into existing_license;

  insert into public.trial_entitlements (hwid_hash, license_key)
  values (p_hwid_hash, p_key);

  insert into public.license_hwid (license_id, hwid_hash)
  values (existing_license.id, p_hwid_hash);

  insert into public.license_audit (license_key, action, actor, changes)
  values (p_key, 'created', 'trial', jsonb_build_object('source', 'automatic_trial'));

  return to_jsonb(existing_license);
end;
$$;

create or replace function public.customer_dashboard(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'licenses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'license_id', license.id,
        'key', license.key,
        'plan', license.plan,
        'duration_hours', license.duration_hours,
        'expires_at', license.expires_at,
        'activated_at', license.activated_at,
        'revoked', license.revoked,
        'created_at', license.created_at,
        'share_bonus_hours', license.share_bonus_hours,
        'hwid_count', (
          select count(*) from public.license_hwid as binding where binding.license_id = license.id
        ),
        'max_hwid_count', license.max_hwid_count,
        'share_link', (
          select jsonb_build_object(
            'code', share.code,
            'expires_at', share.expires_at,
            'claim_count', share.claim_count,
            'max_claims', share.max_claims,
            'reward_days', share.reward_days
          )
          from public.share_links as share
          where share.owner_key_id = license.id and share.active
            and share.expires_at > statement_timestamp()
            and share.claim_count < share.max_claims
          order by share.created_at desc
          limit 1
        ),
        'status', case
          when license.revoked then 'revoked'
          when license.activated_at is null then 'unactivated'
          when license.expires_at is not null and license.expires_at <= statement_timestamp() then 'expired'
          else 'active'
        end,
        'remaining_seconds', case
          when license.plan = 'lifetime' then null
          when license.expires_at is null then null
          else greatest(0, floor(extract(epoch from (license.expires_at - statement_timestamp())))::bigint)
        end
      ) order by license.created_at desc)
      from public.licenses as license
      where license.owner_user_id = p_user_id
    ), '[]'::jsonb),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', orders.id,
        'plan_code', orders.plan_code,
        'price_vnd', orders.price_vnd,
        'transfer_reference', orders.transfer_reference,
        'status', orders.status,
        'license_key', orders.license_key,
        'created_at', orders.created_at,
        'reviewed_at', orders.reviewed_at
      ) order by orders.created_at desc)
      from public.purchase_orders as orders
      where orders.user_id = p_user_id
    ), '[]'::jsonb)
  );
$$;

drop function public.customer_create_share_link(uuid, text, text);
create function public.customer_create_share_link(
  p_user_id uuid,
  p_license_id uuid,
  p_code text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  share public.share_links%rowtype;
  owner_hash text;
begin
  select * into license
  from public.licenses
  where id = p_license_id and owner_user_id = p_user_id
  for update;
  if not found or license.revoked or license.activated_at is null
     or license.expires_at is null or license.expires_at <= statement_timestamp() then
    raise exception 'license cannot create share link';
  end if;

  select hwid_hash into owner_hash
  from public.license_hwid
  where license_id = license.id
  order by created_at
  limit 1;
  if owner_hash is null then raise exception 'license cannot create share link'; end if;

  update public.share_links
  set active = false
  where owner_key_id = license.id and active and expires_at <= statement_timestamp();

  select * into share
  from public.share_links
  where owner_key_id = license.id and active
    and expires_at > statement_timestamp();
  if found then return to_jsonb(share); end if;

  insert into public.share_links (
    code, owner_user_id, owner_license_key, owner_key_id, owner_hwid_hash, expires_at
  ) values (
    p_code, p_user_id, license.key, license.id, owner_hash,
    statement_timestamp() + interval '24 hours'
  )
  returning * into share;

  return to_jsonb(share);
end;
$$;

drop function public.customer_claim_share_reward(text, uuid, text, text);
create function public.customer_claim_share_reward(
  p_code text,
  p_user_id uuid,
  p_license_id uuid
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  share public.share_links%rowtype;
  license public.licenses%rowtype;
  claimer_hash text;
begin
  select * into share
  from public.share_links
  where code = p_code
  for update;
  if not found or not share.active or share.expires_at <= statement_timestamp() then
    raise exception 'share link unavailable';
  end if;
  if share.owner_user_id = p_user_id then raise exception 'owner cannot claim share'; end if;
  if share.claim_count >= share.max_claims then raise exception 'share claim limit reached'; end if;

  select * into license
  from public.licenses
  where id = p_license_id and owner_user_id = p_user_id
  for update;
  if not found or license.plan <> 'trial' or license.revoked or license.activated_at is null
     or license.expires_at is null or license.expires_at <= statement_timestamp() then
    raise exception 'license cannot claim share';
  end if;

  select hwid_hash into claimer_hash
  from public.license_hwid
  where license_id = license.id
  order by created_at
  limit 1;
  if claimer_hash is null then raise exception 'license cannot claim share'; end if;
  if share.owner_hwid_hash = claimer_hash
     or exists (
       select 1 from public.license_hwid
       where license_id = share.owner_key_id and hwid_hash = claimer_hash
     ) then
    raise exception 'owner cannot claim share';
  end if;
  if license.share_bonus_hours + 72 > 720 then raise exception 'share bonus limit reached'; end if;

  insert into public.share_claims (
    share_link_id, claimer_user_id, claimer_license_key, claimer_key_id, claimer_hwid_hash
  ) values (
    share.id, p_user_id, license.key, license.id, claimer_hash
  );

  update public.licenses
  set expires_at = expires_at + interval '3 days',
      duration_hours = duration_hours + 72,
      share_bonus_hours = share_bonus_hours + 72
  where id = license.id
  returning * into license;

  update public.share_links
  set claim_count = claim_count + 1
  where id = share.id
  returning * into share;
  if share.claim_count >= share.max_claims then
    update public.share_links set active = false where id = share.id;
  end if;

  return jsonb_build_object(
    'license_id', license.id,
    'key_masked', '****' || right(license.key, 4),
    'expires_at', license.expires_at,
    'remaining_seconds', greatest(0, floor(extract(epoch from (license.expires_at - statement_timestamp())))::bigint),
    'share_bonus_hours', license.share_bonus_hours,
    'claim_count', share.claim_count
  );
end;
$$;

revoke all on function public.activate_license(text, text) from public, anon, authenticated;
revoke all on function public.validate_license(text, text) from public, anon, authenticated;
revoke all on function public.activate_account_license(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.validate_account_license(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.admin_list_licenses() from public, anon, authenticated;
revoke all on function public.admin_update_license(text, text, integer, timestamptz, boolean, integer) from public, anon, authenticated;
revoke all on function public.admin_reset_license_hwid(text) from public, anon, authenticated;
revoke all on function public.create_or_get_trial(text, text, text) from public, anon, authenticated;
revoke all on function public.customer_dashboard(uuid) from public, anon, authenticated;
revoke all on function public.customer_create_share_link(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.customer_claim_share_reward(text, uuid, uuid) from public, anon, authenticated;

grant execute on function public.activate_license(text, text) to service_role;
grant execute on function public.validate_license(text, text) to service_role;
grant execute on function public.activate_account_license(uuid, uuid, text) to service_role;
grant execute on function public.validate_account_license(uuid, uuid, text) to service_role;
grant execute on function public.admin_list_licenses() to service_role;
grant execute on function public.admin_update_license(text, text, integer, timestamptz, boolean, integer) to service_role;
grant execute on function public.admin_reset_license_hwid(text) to service_role;
grant execute on function public.create_or_get_trial(text, text, text) to service_role;
grant execute on function public.customer_dashboard(uuid) to service_role;
grant execute on function public.customer_create_share_link(uuid, uuid, text) to service_role;
grant execute on function public.customer_claim_share_reward(text, uuid, uuid) to service_role;

notify pgrst, 'reload schema';
