-- Wayne External keeps legacy plan codes and prices.
-- Wayne Internal uses internal_* plan codes and exactly 2x the External prices.

alter table public.purchase_orders drop constraint if exists purchase_orders_plan_code_check;
alter table public.purchase_orders drop constraint if exists purchase_orders_plan_duration;

alter table public.purchase_orders
  add constraint purchase_orders_plan_code_check
  check (plan_code in (
	'day', 'month', 'three_months', 'lifetime',
	'internal_day', 'internal_month', 'internal_three_months', 'internal_lifetime'
  ));

alter table public.purchase_orders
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

revoke all on function public.customer_create_purchase_order(uuid, text, text) from public, anon, authenticated;
grant execute on function public.customer_create_purchase_order(uuid, text, text) to service_role;

notify pgrst, 'reload schema';
