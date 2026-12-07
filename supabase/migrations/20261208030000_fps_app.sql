create table if not exists public.fps_app_releases (
  id uuid primary key default gen_random_uuid(),
  version text not null check (char_length(btrim(version)) between 1 and 40),
  release_notes text not null default '' check (char_length(release_notes) <= 1000),
  file_name text not null check (char_length(file_name) between 1 and 120),
  storage_path text not null unique,
  size_bytes bigint not null check (size_bytes between 1 and 268435456),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending', 'ready')),
  active boolean not null default false,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

create unique index if not exists fps_app_one_active_release_idx
  on public.fps_app_releases (active)
  where active;
create index if not exists fps_app_releases_created_idx
  on public.fps_app_releases (created_at desc);

alter table public.fps_app_releases enable row level security;
revoke all on table public.fps_app_releases from public, anon, authenticated;
grant select, insert, update, delete on table public.fps_app_releases to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fps-app', 'fps-app', false, 268435456, array['application/octet-stream'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.admin_list_fps_releases()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(row_to_json(release) order by release.created_at desc), '[]'::jsonb)
  from (
    select id, version, release_notes, file_name, size_bytes, sha256, status, active, created_at, updated_at
    from public.fps_app_releases
  ) as release;
$$;

create or replace function public.admin_create_fps_release(
  p_version text,
  p_release_notes text,
  p_file_name text,
  p_storage_path text,
  p_size_bytes bigint,
  p_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  release public.fps_app_releases%rowtype;
begin
  if p_version is null or char_length(btrim(p_version)) not between 1 and 40
     or p_release_notes is null or char_length(p_release_notes) > 1000
     or p_file_name is null or char_length(p_file_name) not between 1 and 120
     or p_storage_path is null or char_length(p_storage_path) not between 1 and 300
     or p_size_bytes is null or p_size_bytes not between 1 and 268435456
     or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  insert into public.fps_app_releases (
    version, release_notes, file_name, storage_path, size_bytes, sha256, status, active
  ) values (
    btrim(p_version), p_release_notes, p_file_name, p_storage_path, p_size_bytes, p_sha256, 'pending', false
  )
  returning * into release;

  return jsonb_build_object('ok', true, 'release', to_jsonb(release));
end;
$$;

create or replace function public.admin_finalize_fps_release(
  p_id uuid,
  p_size_bytes bigint,
  p_sha256 text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  release public.fps_app_releases%rowtype;
begin
  select * into release
  from public.fps_app_releases
  where id = p_id and status = 'pending'
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if p_size_bytes is distinct from release.size_bytes
     or p_sha256 is distinct from release.sha256 then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  update public.fps_app_releases
  set active = false
  where active;

  update public.fps_app_releases
  set status = 'ready',
      active = true,
      updated_at = statement_timestamp()
  where id = p_id
  returning * into release;

  return jsonb_build_object('ok', true, 'release', to_jsonb(release));
end;
$$;

create or replace function public.admin_delete_fps_release(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed public.fps_app_releases%rowtype;
begin
  delete from public.fps_app_releases
  where id = p_id and not active
  returning * into removed;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found_or_active');
  end if;
  return jsonb_build_object('ok', true, 'storage_path', removed.storage_path);
end;
$$;

create or replace function public.client_latest_fps_release()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'available', true,
        'release', jsonb_build_object(
          'id', id,
          'version', version,
          'release_notes', release_notes,
          'file_name', file_name,
          'storage_path', storage_path,
          'size_bytes', size_bytes,
          'sha256', sha256,
          'updated_at', updated_at
        )
      )
      from public.fps_app_releases
      where active and status = 'ready'
      order by updated_at desc
      limit 1
    ),
    jsonb_build_object('available', false)
  );
$$;

revoke all on function public.admin_list_fps_releases() from public, anon, authenticated;
revoke all on function public.admin_create_fps_release(text, text, text, text, bigint, text) from public, anon, authenticated;
revoke all on function public.admin_finalize_fps_release(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.admin_delete_fps_release(uuid) from public, anon, authenticated;
revoke all on function public.client_latest_fps_release() from public, anon, authenticated;

grant execute on function public.admin_list_fps_releases() to service_role;
grant execute on function public.admin_create_fps_release(text, text, text, text, bigint, text) to service_role;
grant execute on function public.admin_finalize_fps_release(uuid, bigint, text) to service_role;
grant execute on function public.admin_delete_fps_release(uuid) to service_role;
grant execute on function public.client_latest_fps_release() to service_role;
