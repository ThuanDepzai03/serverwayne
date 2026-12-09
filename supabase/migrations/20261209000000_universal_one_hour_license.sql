alter table public.licenses
  drop constraint if exists licenses_edition_check,
  add constraint licenses_edition_check
    check (edition in ('external', 'internal', 'both'));

alter table public.purchase_orders
  drop constraint if exists purchase_orders_plan_check,
  drop constraint if exists purchase_orders_plan_code_check,
  drop constraint if exists purchase_orders_plan_duration,
  add constraint purchase_orders_plan_check
    check (plan in ('hour', 'day', 'month', 'lifetime')),
  add constraint purchase_orders_plan_code_check
    check (plan_code in (
      'day', 'month', 'three_months', 'lifetime',
      'internal_day', 'internal_month', 'internal_three_months', 'internal_lifetime',
      'universal_hour'
    )),
  add constraint purchase_orders_plan_duration
    check (
      (plan_code = 'day' and plan = 'day' and duration_hours = 24 and price_vnd = 5000)
      or (plan_code = 'month' and plan = 'month' and duration_hours = 720 and price_vnd = 60000)
      or (plan_code = 'three_months' and plan = 'month' and duration_hours = 2160 and price_vnd = 120000)
      or (plan_code = 'lifetime' and plan = 'lifetime' and duration_hours = 0 and price_vnd = 250000)
      or (plan_code = 'internal_day' and plan = 'day' and duration_hours = 24 and price_vnd = 10000)
      or (plan_code = 'internal_month' and plan = 'month' and duration_hours = 720 and price_vnd = 120000)
      or (plan_code = 'internal_three_months' and plan = 'month' and duration_hours = 2160 and price_vnd = 240000)
      or (plan_code = 'internal_lifetime' and plan = 'lifetime' and duration_hours = 0 and price_vnd = 500000)
      or (plan_code = 'universal_hour' and plan = 'hour' and duration_hours = 1 and price_vnd = 5000)
    );

create or replace function public.customer_create_purchase_order(
  p_user_id uuid,
  p_plan_code text,
  p_transfer_reference text
)
returns jsonb
language plpgsql
set search_path = ''
security definer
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
    when 'internal_day' then plan := 'day'; duration := 24; price := 10000;
    when 'internal_month' then plan := 'month'; duration := 720; price := 120000;
    when 'internal_three_months' then plan := 'month'; duration := 2160; price := 240000;
    when 'internal_lifetime' then plan := 'lifetime'; duration := 0; price := 500000;
    when 'universal_hour' then plan := 'hour'; duration := 1; price := 5000;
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
  if p_plan not in ('trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime')
     or p_edition not in ('external', 'internal', 'both')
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
      case
        when order_row.plan_code = 'universal_hour' then 'both'
        when left(order_row.plan_code, 9) = 'internal_' then 'internal'
        else 'external'
      end,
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
        'edition', license.edition,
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
    select 1 from public.licenses where key = p_key and edition in ('internal', 'both')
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
    select 1 from public.licenses where key = p_key and edition in ('internal', 'both')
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
    select 1 from public.licenses where id = p_license_id and edition in ('internal', 'both')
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
    select 1 from public.licenses where id = p_license_id and edition in ('internal', 'both')
  ) then
    return jsonb_build_object('valid', false, 'error', 'dll_access_required');
  end if;

  update public.dll_assets set download_count = download_count + 1
  where id = p_id and active and status = 'ready' returning * into asset;
  if not found then return jsonb_build_object('valid', false, 'error', 'not_found'); end if;
  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

notify pgrst, 'reload schema';
