-- Convert each approved order at 1.15x the VND/USD rate, rounded up to the next $0.50 increment.
do $$
declare
  existing_generation "char";
  existing_type text;
  existing_expression text;
begin
  select attribute.attgenerated, format_type(attribute.atttypid, attribute.atttypmod), pg_get_expr(definition.adbin, definition.adrelid)
  into existing_generation, existing_type, existing_expression
  from pg_attribute as attribute
  left join pg_attrdef as definition
    on definition.adrelid = attribute.attrelid
    and definition.adnum = attribute.attnum
  where attribute.attrelid = 'public.purchase_orders'::regclass
    and attribute.attname = 'prize_contribution_cents'
    and not attribute.attisdropped;

  if not found then
    alter table public.purchase_orders
      add column prize_contribution_cents bigint generated always as (
        case
          when status = 'approved'
            then ((price_vnd::bigint * 23 + 249999) / 250000) * 50
          else 0
        end
      ) stored;
  elsif existing_generation <> 's'
    or existing_type <> 'bigint'
    or existing_expression is null
    or position('price_vnd' in existing_expression) = 0
    or position('approved' in existing_expression) = 0
    or position('23' in existing_expression) = 0
    or position('249999' in existing_expression) = 0
    or position('250000' in existing_expression) = 0
    or position('50' in existing_expression) = 0 then
    raise exception 'purchase_orders.prize_contribution_cents already exists with an unexpected definition';
  end if;
end;
$$;

create index if not exists purchase_orders_approved_reviewed_idx
  on public.purchase_orders (reviewed_at)
  where status = 'approved';

create table if not exists public.tournament_results (
  quarter_start date primary key,
  quarter_end date not null,
  total_pool_cents bigint not null check (total_pool_cents >= 0),
  prize_budget_cents bigint not null check (prize_budget_cents >= 0),
  retained_cents bigint not null check (retained_cents >= 0),
  first_place_team text not null,
  second_place_team text not null,
  third_place_team text not null,
  first_prize_cents bigint not null check (first_prize_cents >= 0),
  second_prize_cents bigint not null check (second_prize_cents >= 0),
  third_prize_cents bigint not null check (third_prize_cents >= 0),
  finalized_at timestamptz not null default statement_timestamp(),
  constraint tournament_results_quarter_bounds check (
    extract(day from quarter_start) = 1
    and extract(month from quarter_start) in (1, 4, 7, 10)
    and quarter_end = (quarter_start + interval '3 months')::date
  ),
  constraint tournament_results_distinct_teams check (
    lower(first_place_team) <> lower(second_place_team)
    and lower(first_place_team) <> lower(third_place_team)
    and lower(second_place_team) <> lower(third_place_team)
  ),
  constraint tournament_results_prize_total check (
    first_prize_cents + second_prize_cents + third_prize_cents = prize_budget_cents
    and prize_budget_cents + retained_cents = total_pool_cents
  )
);

alter table public.tournament_results enable row level security;
revoke all on table public.tournament_results from public, anon, authenticated;
grant select, insert, update on table public.tournament_results to service_role;

create table if not exists public.tournament_payouts (
  quarter_start date not null references public.tournament_results(quarter_start) on delete cascade,
  place smallint not null check (place in (1, 2, 3)),
  team_name text not null,
  amount_cents bigint not null check (amount_cents >= 0),
  paid_at timestamptz,
  payment_reference text check (
    payment_reference is null or length(payment_reference) <= 120
  ),
  created_at timestamptz not null default statement_timestamp(),
  primary key (quarter_start, place)
);

alter table public.tournament_payouts enable row level security;
revoke all on table public.tournament_payouts from public, anon, authenticated;
grant select, insert, update on table public.tournament_payouts to service_role;

create or replace function public.calculate_tournament_prize_shares(p_pool_cents bigint)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with pool as (
    select greatest(coalesce(p_pool_cents, 0), 0)::bigint as pool_cents
  ),
  budget as (
    select
      pool_cents,
      (pool_cents * 65) / 100 as prize_budget_cents
    from pool
  ),
  -- Preserve the original 50:25:10 ratio as integer weights; allocate leftover cents by remainder.
  raw_shares as (
    select
      1 as place,
      pool_cents,
      prize_budget_cents,
      (prize_budget_cents * 10) / 17 as base_cents,
      mod(prize_budget_cents * 10, 17) as remainder
    from budget
    union all
    select
      2,
      pool_cents,
      prize_budget_cents,
      (prize_budget_cents * 5) / 17,
      mod(prize_budget_cents * 5, 17)
    from budget
    union all
    select
      3,
      pool_cents,
      prize_budget_cents,
      (prize_budget_cents * 2) / 17,
      mod(prize_budget_cents * 2, 17)
    from budget
  ),
  ranked_shares as (
    select
      *,
      row_number() over (order by remainder desc, place) as remainder_rank,
      prize_budget_cents - sum(base_cents) over () as extra_cents
    from raw_shares
  )
  select jsonb_build_object(
    'pool_cents', max(pool_cents),
    'prize_budget_cents', max(prize_budget_cents),
    'retained_cents', max(pool_cents) - max(prize_budget_cents),
    'prizes', jsonb_agg(
      jsonb_build_object(
        'place', place,
        'amount_cents', base_cents + case when remainder_rank <= extra_cents then 1 else 0 end
      )
      order by place
    )
  )
  from ranked_shares;
$$;

create or replace function public.public_tournament_prizes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_start date;
  current_end date;
  current_pool bigint;
  current_shares jsonb;
  history jsonb;
begin
  current_start := date_trunc(
    'quarter',
    statement_timestamp() at time zone 'Asia/Ho_Chi_Minh'
  )::date;
  current_end := (current_start + interval '3 months')::date;

  select coalesce(sum(purchase.prize_contribution_cents), 0)::bigint
  into current_pool
  from public.purchase_orders as purchase
  where purchase.status = 'approved'
    and purchase.reviewed_at >= (current_start::timestamp at time zone 'Asia/Ho_Chi_Minh')
    and purchase.reviewed_at < (current_end::timestamp at time zone 'Asia/Ho_Chi_Minh');

  current_shares := public.calculate_tournament_prize_shares(current_pool);

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'quarter_start', results.quarter_start,
      'quarter_end', results.quarter_end,
      'status', 'finalized',
      'prizes', jsonb_build_array(
        jsonb_build_object(
          'place', 1,
          'team', results.first_place_team,
          'amount_cents', results.first_prize_cents
        ),
        jsonb_build_object(
          'place', 2,
          'team', results.second_place_team,
          'amount_cents', results.second_prize_cents
        ),
        jsonb_build_object(
          'place', 3,
          'team', results.third_place_team,
          'amount_cents', results.third_prize_cents
        )
      )
    )
    order by results.quarter_start desc
  ), '[]'::jsonb)
  into history
  from (
    select *
    from public.tournament_results
    order by quarter_start desc
    limit 12
  ) as results;

  return jsonb_build_object(
    'current', jsonb_build_object(
      'quarter_start', current_start,
      'quarter_end', current_end,
      'status', 'estimated',
      'prizes', current_shares -> 'prizes'
    ),
    'history', history
  );
end;
$$;

create or replace function public.admin_tournament_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_start date;
  current_end date;
  current_pool bigint;
  current_shares jsonb;
  quarters jsonb;
begin
  current_start := date_trunc(
    'quarter',
    statement_timestamp() at time zone 'Asia/Ho_Chi_Minh'
  )::date;
  current_end := (current_start + interval '3 months')::date;

  select coalesce(sum(purchase.prize_contribution_cents), 0)::bigint
  into current_pool
  from public.purchase_orders as purchase
  where purchase.status = 'approved'
    and purchase.reviewed_at >= (current_start::timestamp at time zone 'Asia/Ho_Chi_Minh')
    and purchase.reviewed_at < (current_end::timestamp at time zone 'Asia/Ho_Chi_Minh');

  current_shares := public.calculate_tournament_prize_shares(current_pool);

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'quarter_start', period.quarter_start,
      'quarter_end', period.quarter_end,
      'closed', period.quarter_start < current_start,
      'finalized', results.finalized_at is not null,
      'can_finalize', period.quarter_start < current_start and results.finalized_at is null,
      'pool_cents', case
        when results.finalized_at is null then shares.data -> 'pool_cents'
        else to_jsonb(results.total_pool_cents)
      end,
      'prize_budget_cents', case
        when results.finalized_at is null then shares.data -> 'prize_budget_cents'
        else to_jsonb(results.prize_budget_cents)
      end,
      'retained_cents', case
        when results.finalized_at is null then shares.data -> 'retained_cents'
        else to_jsonb(results.retained_cents)
      end,
      'prizes', case
        when results.finalized_at is null then shares.data -> 'prizes'
        else jsonb_build_array(
          jsonb_build_object(
            'place', 1,
            'team', results.first_place_team,
            'amount_cents', results.first_prize_cents
          ),
          jsonb_build_object(
            'place', 2,
            'team', results.second_place_team,
            'amount_cents', results.second_prize_cents
          ),
          jsonb_build_object(
            'place', 3,
            'team', results.third_place_team,
            'amount_cents', results.third_prize_cents
          )
        )
      end,
      'first_place_team', results.first_place_team,
      'second_place_team', results.second_place_team,
      'third_place_team', results.third_place_team,
      'finalized_at', results.finalized_at,
      'payouts', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'place', payout.place,
            'team', payout.team_name,
            'amount_cents', payout.amount_cents,
            'paid_at', payout.paid_at,
            'payment_reference', payout.payment_reference
          )
          order by payout.place
        )
        from public.tournament_payouts as payout
        where payout.quarter_start = period.quarter_start
      ), '[]'::jsonb)
    )
    order by period.quarter_start desc
  ), '[]'::jsonb)
  into quarters
  from (
    select
      (current_start - (sequence.number * interval '3 months'))::date as quarter_start,
      (current_start - (sequence.number * interval '3 months') + interval '3 months')::date as quarter_end
    from generate_series(0, 7) as sequence(number)
  ) as period
  cross join lateral (
    select coalesce(sum(purchase.prize_contribution_cents), 0)::bigint as pool_cents
    from public.purchase_orders as purchase
    where purchase.status = 'approved'
      and purchase.reviewed_at >= (period.quarter_start::timestamp at time zone 'Asia/Ho_Chi_Minh')
      and purchase.reviewed_at < (period.quarter_end::timestamp at time zone 'Asia/Ho_Chi_Minh')
  ) as pool
  cross join lateral (
    select public.calculate_tournament_prize_shares(pool.pool_cents) as data
  ) as shares
  left join public.tournament_results as results
    on results.quarter_start = period.quarter_start;

  return jsonb_build_object(
    'current', jsonb_build_object(
      'quarter_start', current_start,
      'quarter_end', current_end
    ) || current_shares,
    'quarters', quarters
  );
end;
$$;

create or replace function public.admin_finalize_tournament(
  p_quarter_start date,
  p_first_place_team text,
  p_second_place_team text,
  p_third_place_team text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_start date;
  quarter_end date;
  pool_cents bigint;
  share_data jsonb;
  first_prize bigint;
  second_prize bigint;
  third_prize bigint;
  result_row public.tournament_results%rowtype;
begin
  if p_quarter_start is null
    or extract(day from p_quarter_start) <> 1
    or extract(month from p_quarter_start) not in (1, 4, 7, 10) then
    raise exception 'invalid_tournament_quarter';
  end if;

  if p_first_place_team is null or length(btrim(p_first_place_team)) not between 1 and 80
    or p_second_place_team is null or length(btrim(p_second_place_team)) not between 1 and 80
    or p_third_place_team is null or length(btrim(p_third_place_team)) not between 1 and 80
    or lower(btrim(p_first_place_team)) = lower(btrim(p_second_place_team))
    or lower(btrim(p_first_place_team)) = lower(btrim(p_third_place_team))
    or lower(btrim(p_second_place_team)) = lower(btrim(p_third_place_team)) then
    raise exception 'invalid_tournament_teams';
  end if;

  current_start := date_trunc(
    'quarter',
    statement_timestamp() at time zone 'Asia/Ho_Chi_Minh'
  )::date;
  if p_quarter_start >= current_start then
    raise exception 'tournament_quarter_not_closed';
  end if;

  quarter_end := (p_quarter_start + interval '3 months')::date;
  select coalesce(sum(purchase.prize_contribution_cents), 0)::bigint
  into pool_cents
  from public.purchase_orders as purchase
  where purchase.status = 'approved'
    and purchase.reviewed_at >= (p_quarter_start::timestamp at time zone 'Asia/Ho_Chi_Minh')
    and purchase.reviewed_at < (quarter_end::timestamp at time zone 'Asia/Ho_Chi_Minh');

  share_data := public.calculate_tournament_prize_shares(pool_cents);
  first_prize := (share_data -> 'prizes' -> 0 ->> 'amount_cents')::bigint;
  second_prize := (share_data -> 'prizes' -> 1 ->> 'amount_cents')::bigint;
  third_prize := (share_data -> 'prizes' -> 2 ->> 'amount_cents')::bigint;

  insert into public.tournament_results (
    quarter_start,
    quarter_end,
    total_pool_cents,
    prize_budget_cents,
    retained_cents,
    first_place_team,
    second_place_team,
    third_place_team,
    first_prize_cents,
    second_prize_cents,
    third_prize_cents
  ) values (
    p_quarter_start,
    quarter_end,
    pool_cents,
    (share_data ->> 'prize_budget_cents')::bigint,
    (share_data ->> 'retained_cents')::bigint,
    btrim(p_first_place_team),
    btrim(p_second_place_team),
    btrim(p_third_place_team),
    first_prize,
    second_prize,
    third_prize
  )
  on conflict (quarter_start) do nothing
  returning * into result_row;

  if not found then
    raise exception 'tournament_already_finalized';
  end if;

  insert into public.tournament_payouts (
    quarter_start,
    place,
    team_name,
    amount_cents
  ) values
    (result_row.quarter_start, 1, result_row.first_place_team, result_row.first_prize_cents),
    (result_row.quarter_start, 2, result_row.second_place_team, result_row.second_prize_cents),
    (result_row.quarter_start, 3, result_row.third_place_team, result_row.third_prize_cents);

  return jsonb_build_object(
    'quarter_start', result_row.quarter_start,
    'quarter_end', result_row.quarter_end,
    'pool_cents', result_row.total_pool_cents,
    'prize_budget_cents', result_row.prize_budget_cents,
    'retained_cents', result_row.retained_cents,
    'first_place_team', result_row.first_place_team,
    'second_place_team', result_row.second_place_team,
    'third_place_team', result_row.third_place_team,
    'prizes', jsonb_build_array(
      jsonb_build_object('place', 1, 'team', result_row.first_place_team, 'amount_cents', result_row.first_prize_cents),
      jsonb_build_object('place', 2, 'team', result_row.second_place_team, 'amount_cents', result_row.second_prize_cents),
      jsonb_build_object('place', 3, 'team', result_row.third_place_team, 'amount_cents', result_row.third_prize_cents)
    ),
    'finalized_at', result_row.finalized_at
  );
end;
$$;

create or replace function public.admin_mark_tournament_payout(
  p_quarter_start date,
  p_place integer,
  p_payment_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payout_row public.tournament_payouts%rowtype;
begin
  if p_place not in (1, 2, 3)
    or (p_payment_reference is not null and length(btrim(p_payment_reference)) > 120) then
    raise exception 'invalid_tournament_payout';
  end if;

  select * into payout_row
  from public.tournament_payouts
  where quarter_start = p_quarter_start and place = p_place
  for update;

  if not found then
    raise exception 'tournament_payout_not_found';
  end if;
  if payout_row.paid_at is not null then
    raise exception 'tournament_payout_already_marked';
  end if;

  update public.tournament_payouts
  set paid_at = statement_timestamp(),
      payment_reference = nullif(btrim(p_payment_reference), '')
  where quarter_start = p_quarter_start and place = p_place
  returning * into payout_row;

  return jsonb_build_object(
    'quarter_start', payout_row.quarter_start,
    'place', payout_row.place,
    'team', payout_row.team_name,
    'amount_cents', payout_row.amount_cents,
    'paid_at', payout_row.paid_at,
    'payment_reference', payout_row.payment_reference
  );
end;
$$;

revoke all on function public.calculate_tournament_prize_shares(bigint) from public, anon, authenticated;
revoke all on function public.public_tournament_prizes() from public, anon, authenticated;
revoke all on function public.admin_tournament_summary() from public, anon, authenticated;
revoke all on function public.admin_finalize_tournament(date, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_mark_tournament_payout(date, integer, text) from public, anon, authenticated;
grant execute on function public.calculate_tournament_prize_shares(bigint) to service_role;
grant execute on function public.public_tournament_prizes() to anon, authenticated, service_role;
grant execute on function public.admin_tournament_summary() to service_role;
grant execute on function public.admin_finalize_tournament(date, text, text, text) to service_role;
grant execute on function public.admin_mark_tournament_payout(date, integer, text) to service_role;
