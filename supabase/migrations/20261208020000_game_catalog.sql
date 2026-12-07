create table if not exists public.game_catalog (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  slug text not null unique check (char_length(slug) between 1 and 80),
  process_name text not null default '' check (char_length(process_name) <= 200),
  active boolean not null default true,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

insert into public.game_catalog (name, slug, process_name)
values
  ('Counter-Strike 2', 'cs2', 'cs2.exe'),
  ('Universal', 'universal', '')
on conflict (slug) do update
  set name = excluded.name,
      process_name = excluded.process_name;

alter table public.game_catalog enable row level security;
revoke all on table public.game_catalog from public, anon, authenticated;
grant select, insert, update, delete on table public.game_catalog to service_role;

alter table public.dll_assets
  add column if not exists game_id uuid references public.game_catalog(id) on delete set null;

create index if not exists dll_assets_game_idx on public.dll_assets (game_id, active, created_at desc);

create or replace function public.admin_list_games()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', id,
      'name', name,
      'slug', slug,
      'process_name', process_name,
      'active', active,
      'created_at', created_at,
      'updated_at', updated_at
    ) order by created_at desc
  ), '[]'::jsonb)
  from public.game_catalog;
$$;

create or replace function public.admin_create_game(
  p_name text,
  p_slug text,
  p_process_name text,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  game public.game_catalog%rowtype;
  normalized_slug text := lower(regexp_replace(trim(coalesce(p_slug, p_name)), '[^a-zA-Z0-9]+', '-', 'g'));
begin
  normalized_slug := trim(both '-' from normalized_slug);
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 or normalized_slug = '' then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  insert into public.game_catalog (name, slug, process_name, active)
  values (
    btrim(p_name),
    normalized_slug,
    lower(trim(coalesce(p_process_name, ''))),
    coalesce(p_active, true)
  )
  returning * into game;

  return jsonb_build_object('ok', true, 'game', to_jsonb(game));
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'slug_exists');
end;
$$;

create or replace function public.admin_update_game(
  p_id uuid,
  p_name text,
  p_slug text,
  p_process_name text,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  game public.game_catalog%rowtype;
  normalized_slug text := lower(regexp_replace(trim(coalesce(p_slug, p_name)), '[^a-zA-Z0-9]+', '-', 'g'));
begin
  normalized_slug := trim(both '-' from normalized_slug);
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 or normalized_slug = '' then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  update public.game_catalog
  set name = btrim(p_name),
      slug = normalized_slug,
      process_name = lower(trim(coalesce(p_process_name, ''))),
      active = coalesce(p_active, active),
      updated_at = statement_timestamp()
  where id = p_id
  returning * into game;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'game', to_jsonb(game));
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'slug_exists');
end;
$$;

create or replace function public.admin_delete_game(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_id uuid;
begin
  delete from public.game_catalog where id = p_id returning id into deleted_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.client_list_games(p_key text, p_hwid text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  gate jsonb;
begin
  gate := public.client_check_license(p_key, p_hwid);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then
    return gate;
  end if;

  return jsonb_build_object(
    'valid', true,
    'license', gate -> 'license',
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id,
        'name', name,
        'slug', slug,
        'process_name', process_name
      ) order by name)
      from public.game_catalog
      where active
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.admin_list_games() from public, anon, authenticated;
revoke all on function public.admin_create_game(text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.admin_update_game(uuid, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.admin_delete_game(uuid) from public, anon, authenticated;
revoke all on function public.client_list_games(text, text) from public, anon, authenticated;

grant execute on function public.admin_list_games() to service_role;
grant execute on function public.admin_create_game(text, text, text, boolean) to service_role;
grant execute on function public.admin_update_game(uuid, text, text, text, boolean) to service_role;
grant execute on function public.admin_delete_game(uuid) to service_role;
grant execute on function public.client_list_games(text, text) to service_role;

create or replace function public.admin_create_dll(
  p_name text,
  p_version text,
  p_game text,
  p_description text,
  p_file_name text,
  p_storage_path text,
  p_size_bytes bigint,
  p_sha256 text,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset public.dll_assets%rowtype;
  matched_game public.game_catalog%rowtype;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 120
     or p_storage_path is null or char_length(p_storage_path) not between 1 and 300
     or p_file_name is null or char_length(p_file_name) not between 1 and 200 then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  select * into matched_game
  from public.game_catalog
  where lower(name) = lower(coalesce(nullif(btrim(p_game), ''), 'universal'))
     or slug = lower(coalesce(nullif(btrim(p_game), ''), 'universal'))
  limit 1;

  insert into public.dll_assets (
    name, version, game, game_id, description, file_name, storage_path,
    size_bytes, sha256, status, active
  ) values (
    btrim(p_name),
    coalesce(nullif(btrim(p_version), ''), '1.0.0'),
    coalesce(p_game, matched_game.name, 'universal'),
    matched_game.id,
    coalesce(p_description, ''),
    p_file_name,
    p_storage_path,
    greatest(coalesce(p_size_bytes, 0), 0),
    coalesce(p_sha256, ''),
    'pending',
    coalesce(p_active, true)
  )
  returning * into asset;

  return jsonb_build_object('ok', true, 'dll', to_jsonb(asset));
end;
$$;

revoke all on function public.admin_create_dll(text, text, text, text, text, text, bigint, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_create_dll(text, text, text, text, text, text, bigint, text, boolean) to service_role;

create or replace function public.admin_update_dll(
  p_id uuid,
  p_name text,
  p_version text,
  p_game text,
  p_description text,
  p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  asset public.dll_assets%rowtype;
  matched_game public.game_catalog%rowtype;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 120 then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  select * into matched_game
  from public.game_catalog
  where lower(name) = lower(coalesce(nullif(btrim(p_game), ''), 'universal'))
     or slug = lower(coalesce(nullif(btrim(p_game), ''), 'universal'))
  limit 1;

  update public.dll_assets
  set name = btrim(p_name),
      version = coalesce(nullif(btrim(p_version), ''), version),
      game = coalesce(nullif(btrim(p_game), ''), matched_game.name, game),
      game_id = matched_game.id,
      description = coalesce(p_description, description),
      active = coalesce(p_active, active),
      updated_at = statement_timestamp()
  where id = p_id
  returning * into asset;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'dll', to_jsonb(asset));
end;
$$;

revoke all on function public.admin_update_dll(uuid, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_update_dll(uuid, text, text, text, text, boolean) to service_role;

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
  if coalesce((gate ->> 'valid')::boolean, false) is not true then
    return gate;
  end if;

  return jsonb_build_object(
    'valid', true,
    'license', gate -> 'license',
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', name,
        'slug', slug,
        'process_name', process_name
      ) order by name)
      from public.game_catalog
      where active
    ), '[]'::jsonb),
    'dlls', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id,
        'name', name,
        'version', version,
        'game', game,
        'description', description,
        'file_name', file_name,
        'storage_path', storage_path,
        'size_bytes', size_bytes,
        'sha256', sha256,
        'downloads', download_count,
        'updated_at', updated_at
      ) order by created_at desc)
      from public.dll_assets
      where active and status = 'ready'
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.client_list_dlls(text, text) from public, anon, authenticated;
grant execute on function public.client_list_dlls(text, text) to service_role;
