alter table public.licenses
  add column owner_user_id uuid references auth.users(id) on delete set null,
  add column share_bonus_hours integer not null default 0
    check (share_bonus_hours between 0 and 720);

create index licenses_owner_user_id_idx on public.licenses (owner_user_id);

create table public.trial_entitlements (
  hwid_hash text primary key check (length(hwid_hash) = 64),
  license_key text not null unique references public.licenses(key) on delete cascade,
  created_at timestamptz not null default statement_timestamp()
);

alter table public.trial_entitlements enable row level security;
revoke all on table public.trial_entitlements from public, anon, authenticated;
grant select, insert on table public.trial_entitlements to service_role;

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_code text not null check (plan_code in ('day', 'month', 'three_months', 'lifetime')),
  plan text not null check (plan in ('day', 'month', 'lifetime')),
  duration_hours integer not null check (duration_hours >= 0),
  price_vnd integer not null check (price_vnd > 0),
  transfer_reference text not null unique,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  license_key text unique references public.licenses(key) on delete set null,
  created_at timestamptz not null default statement_timestamp(),
  reviewed_at timestamptz,
  constraint purchase_orders_plan_duration check (
    (plan_code = 'day' and plan = 'day' and duration_hours = 24 and price_vnd = 5000)
    or (plan_code = 'month' and plan = 'month' and duration_hours = 720 and price_vnd = 60000)
    or (plan_code = 'three_months' and plan = 'month' and duration_hours = 2160 and price_vnd = 120000)
    or (plan_code = 'lifetime' and plan = 'lifetime' and duration_hours = 0 and price_vnd = 250000)
  )
);

create index purchase_orders_user_created_idx on public.purchase_orders (user_id, created_at desc);
create index purchase_orders_status_created_idx on public.purchase_orders (status, created_at);

create table public.share_links (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  owner_license_key text not null references public.licenses(key) on delete cascade,
  reward_days integer not null default 3 check (reward_days = 3),
  max_claims integer not null default 10 check (max_claims between 1 and 10),
  claim_count integer not null default 0 check (claim_count between 0 and max_claims),
  expires_at timestamptz not null,
  active boolean not null default true,
  created_at timestamptz not null default statement_timestamp()
);

create unique index share_links_one_active_per_license
  on public.share_links (owner_license_key) where active;
create index share_links_active_expiry_idx on public.share_links (active, expires_at);

create table public.share_claims (
  id bigint generated always as identity primary key,
  share_link_id uuid not null references public.share_links(id) on delete cascade,
  claimer_user_id uuid not null references auth.users(id) on delete cascade,
  claimer_license_key text not null references public.licenses(key) on delete cascade,
  claimer_hwid_hash text not null,
  created_at timestamptz not null default statement_timestamp(),
  constraint share_claims_link_user_unique unique (share_link_id, claimer_user_id),
  constraint share_claims_link_license_unique unique (share_link_id, claimer_license_key),
  constraint share_claims_link_hwid_unique unique (share_link_id, claimer_hwid_hash)
);

create index share_claims_link_created_idx on public.share_claims (share_link_id, created_at);

alter table public.purchase_orders enable row level security;
alter table public.share_links enable row level security;
alter table public.share_claims enable row level security;
revoke all on table public.purchase_orders, public.share_links, public.share_claims from public, anon, authenticated;
grant select, insert, update on table public.purchase_orders, public.share_links to service_role;
grant select, insert on table public.share_claims to service_role;
grant usage, select on sequence public.share_claims_id_seq to service_role;
grant select, update on table public.licenses to service_role;

create function public.customer_dashboard(p_user_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'licenses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'key', license.key,
        'plan', license.plan,
        'duration_hours', license.duration_hours,
        'expires_at', license.expires_at,
        'activated_at', license.activated_at,
        'revoked', license.revoked,
        'created_at', license.created_at,
        'share_bonus_hours', license.share_bonus_hours,
        'share_link', (
          select jsonb_build_object(
            'code', share.code,
            'expires_at', share.expires_at,
            'claim_count', share.claim_count,
            'max_claims', share.max_claims,
            'reward_days', share.reward_days
          )
          from public.share_links as share
          where share.owner_license_key = license.key and share.active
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

create function public.create_or_get_trial(
  p_key text,
  p_hwid text,
  p_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  existing_license public.licenses%rowtype;
begin
  if p_key is null or length(p_key) < 24
     or p_hwid is null or length(p_hwid) < 8 or length(p_hwid) > 256
     or p_hwid_hash is null or length(p_hwid_hash) <> 64 then
    raise exception 'invalid trial request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_hwid_hash, 0));
  select * into existing_license
  from public.licenses
  where hwid = p_hwid
  order by created_at asc
  limit 1
  for update;
  if found then
    insert into public.trial_entitlements (hwid_hash, license_key)
    values (p_hwid_hash, existing_license.key)
    on conflict do nothing;
    return to_jsonb(existing_license);
  end if;

  select license.* into existing_license
  from public.trial_entitlements as entitlement
  join public.licenses as license on license.key = entitlement.license_key
  where entitlement.hwid_hash = p_hwid_hash
  for update of license;

  if found then return to_jsonb(existing_license); end if;

  insert into public.licenses (
    key, hwid, plan, duration_hours, activated_at, expires_at
  ) values (
    p_key, p_hwid, 'trial', 72, statement_timestamp(), statement_timestamp() + interval '3 days'
  )
  returning * into existing_license;

  insert into public.trial_entitlements (hwid_hash, license_key)
  values (p_hwid_hash, p_key);

  insert into public.license_audit (license_key, action, actor, changes)
  values (p_key, 'created', 'trial', jsonb_build_object('source', 'automatic_trial'));

  return to_jsonb(existing_license);
end;
$$;

create function public.customer_link_license(p_user_id uuid, p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
begin
  select * into license from public.licenses where key = p_key for update;
  if not found then return null; end if;
  if license.owner_user_id = p_user_id then return to_jsonb(license); end if;
  if license.owner_user_id is not null then raise exception 'license already linked'; end if;

  update public.licenses
  set owner_user_id = p_user_id
  where key = p_key
  returning * into license;
  return to_jsonb(license);
end;
$$;

create function public.customer_create_purchase_order(
  p_user_id uuid,
  p_plan_code text,
  p_transfer_reference text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  plan text;
  duration integer;
  price integer;
  new_order public.purchase_orders%rowtype;
begin
  case p_plan_code
    when 'day' then plan := 'day'; duration := 24; price := 5000;
    when 'month' then plan := 'month'; duration := 720; price := 60000;
    when 'three_months' then plan := 'month'; duration := 2160; price := 120000;
    when 'lifetime' then plan := 'lifetime'; duration := 0; price := 250000;
    else raise exception 'invalid purchase plan';
  end case;

  insert into public.purchase_orders (
    user_id, plan_code, plan, duration_hours, price_vnd, transfer_reference
  ) values (
    p_user_id, p_plan_code, plan, duration, price, p_transfer_reference
  )
  returning * into new_order;

  return to_jsonb(new_order);
end;
$$;

create function public.admin_list_purchase_orders()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(to_jsonb(orders) order by orders.created_at desc), '[]'::jsonb)
  from public.purchase_orders as orders;
$$;

create function public.admin_review_purchase_order(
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
      key, plan, duration_hours, owner_user_id
    ) values (
      p_key, order_row.plan, order_row.duration_hours, order_row.user_id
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

create function public.customer_create_share_link(
  p_user_id uuid,
  p_license_key text,
  p_code text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  license public.licenses%rowtype;
  share public.share_links%rowtype;
begin
  select * into license
  from public.licenses
  where key = p_license_key and owner_user_id = p_user_id
  for update;
  if not found or license.revoked or license.activated_at is null
     or license.expires_at is null or license.expires_at <= statement_timestamp() then
    raise exception 'license cannot create share link';
  end if;

  update public.share_links
  set active = false
  where owner_license_key = p_license_key and active and expires_at <= statement_timestamp();

  select * into share
  from public.share_links
  where owner_license_key = p_license_key and active
    and expires_at > statement_timestamp();
  if found then return to_jsonb(share); end if;

  insert into public.share_links (
    code, owner_user_id, owner_license_key, expires_at
  ) values (
    p_code, p_user_id, p_license_key, statement_timestamp() + interval '24 hours'
  )
  returning * into share;

  return to_jsonb(share);
end;
$$;

create function public.customer_claim_share_reward(
  p_code text,
  p_user_id uuid,
  p_license_key text,
  p_hwid_hash text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  share public.share_links%rowtype;
  license public.licenses%rowtype;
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
  where key = p_license_key and owner_user_id = p_user_id
  for update;
  if not found or license.plan <> 'trial' or license.revoked or license.activated_at is null
     or license.expires_at is null or license.expires_at <= statement_timestamp() then
    raise exception 'license cannot claim share';
  end if;
  if p_hwid_hash is null or length(p_hwid_hash) <> 64 then raise exception 'invalid hwid hash'; end if;
  if license.share_bonus_hours + 72 > 720 then raise exception 'share bonus limit reached'; end if;

  insert into public.share_claims (
    share_link_id, claimer_user_id, claimer_license_key, claimer_hwid_hash
  ) values (
    share.id, p_user_id, p_license_key, p_hwid_hash
  );

  update public.licenses
  set expires_at = expires_at + interval '3 days',
      duration_hours = duration_hours + 72,
      share_bonus_hours = share_bonus_hours + 72
  where key = p_license_key
  returning * into license;

  update public.share_links
  set claim_count = claim_count + 1
  where id = share.id
  returning * into share;
  if share.claim_count >= share.max_claims then
    update public.share_links set active = false where id = share.id;
  end if;

  return jsonb_build_object(
    'license_key', license.key,
    'expires_at', license.expires_at,
    'remaining_seconds', greatest(0, floor(extract(epoch from (license.expires_at - statement_timestamp())))::bigint),
    'share_bonus_hours', license.share_bonus_hours,
    'claim_count', share.claim_count
  );
end;
$$;

create function public.get_share_link(p_code text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when share.id is null then null else jsonb_build_object(
    'active', share.active and share.expires_at > statement_timestamp() and share.claim_count < share.max_claims,
    'reward_days', share.reward_days,
    'expires_at', share.expires_at,
    'claim_count', share.claim_count,
    'max_claims', share.max_claims
  ) end
  from (select 1) as singleton
  left join public.share_links as share on share.code = p_code;
$$;

revoke all on function public.customer_dashboard(uuid) from public, anon, authenticated;
revoke all on function public.create_or_get_trial(text, text, text) from public, anon, authenticated;
revoke all on function public.customer_link_license(uuid, text) from public, anon, authenticated;
revoke all on function public.customer_create_purchase_order(uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_list_purchase_orders() from public, anon, authenticated;
revoke all on function public.admin_review_purchase_order(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.customer_create_share_link(uuid, text, text) from public, anon, authenticated;
revoke all on function public.customer_claim_share_reward(text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.get_share_link(text) from public, anon, authenticated;
grant execute on function public.customer_dashboard(uuid) to service_role;
grant execute on function public.create_or_get_trial(text, text, text) to service_role;
grant execute on function public.customer_link_license(uuid, text) to service_role;
grant execute on function public.customer_create_purchase_order(uuid, text, text) to service_role;
grant execute on function public.admin_list_purchase_orders() to service_role;
grant execute on function public.admin_review_purchase_order(uuid, boolean, text) to service_role;
grant execute on function public.customer_create_share_link(uuid, text, text) to service_role;
grant execute on function public.customer_claim_share_reward(text, uuid, text, text) to service_role;
grant execute on function public.get_share_link(text) to service_role;

notify pgrst, 'reload schema';
