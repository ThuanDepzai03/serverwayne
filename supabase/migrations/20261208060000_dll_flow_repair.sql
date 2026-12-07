-- Wayne DLL flow repair
-- Idempotent repair for catalog, private storage bucket, and client/admin RPCs.

create table if not exists public.dll_assets (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  version text not null default '1.0.0',
  game text not null default 'universal',
  description text not null default '',
  file_name text not null,
  storage_path text not null unique,
  size_bytes bigint not null default 0,
  sha256 text not null default '',
  status text not null default 'pending',
  active boolean not null default true,
  download_count bigint not null default 0,
  uploaded_by text not null default 'admin',
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

alter table public.dll_assets add column if not exists game_id uuid;
alter table public.dll_assets enable row level security;
revoke all on table public.dll_assets from public, anon, authenticated;
grant select, insert, update, delete on table public.dll_assets to service_role;

create index if not exists dll_assets_created_idx on public.dll_assets (created_at desc);
create index if not exists dll_assets_active_ready_idx on public.dll_assets (active, status, created_at desc);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dlls', 'dlls', false, 268435456, array['application/octet-stream', 'application/x-msdownload', 'application/zip'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.admin_list_dlls()
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(row_to_json(asset) order by asset.created_at desc), '[]'::jsonb)
  from (select * from public.dll_assets) asset;
$$;

create or replace function public.admin_create_dll(
  p_name text, p_version text, p_game text, p_description text,
  p_file_name text, p_storage_path text, p_size_bytes bigint,
  p_sha256 text, p_active boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare asset public.dll_assets%rowtype;
begin
  if p_name is null or char_length(btrim(p_name)) = 0
     or p_file_name is null or char_length(p_file_name) = 0
     or p_storage_path is null or char_length(p_storage_path) = 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;
  insert into public.dll_assets (
    name, version, game, description, file_name, storage_path,
    size_bytes, sha256, status, active
  ) values (
    btrim(p_name), coalesce(nullif(btrim(p_version), ''), '1.0.0'),
    coalesce(nullif(btrim(p_game), ''), 'universal'), coalesce(p_description, ''),
    p_file_name, p_storage_path, greatest(coalesce(p_size_bytes, 0), 0),
    coalesce(p_sha256, ''), 'pending', coalesce(p_active, true)
  ) returning * into asset;
  return jsonb_build_object('ok', true, 'dll', to_jsonb(asset));
end;
$$;

create or replace function public.admin_finalize_dll(p_id uuid, p_size_bytes bigint, p_sha256 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare asset public.dll_assets%rowtype;
begin
  update public.dll_assets
  set size_bytes = greatest(coalesce(p_size_bytes, 0), 0),
      sha256 = coalesce(nullif(p_sha256, ''), sha256),
      status = 'ready', updated_at = statement_timestamp()
  where id = p_id returning * into asset;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true, 'dll', to_jsonb(asset));
end;
$$;

create or replace function public.admin_update_dll(
  p_id uuid, p_name text, p_version text, p_game text,
  p_description text, p_active boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare asset public.dll_assets%rowtype;
begin
  update public.dll_assets set
    name = btrim(p_name),
    version = coalesce(nullif(btrim(p_version), ''), version),
    game = coalesce(nullif(btrim(p_game), ''), game),
    description = coalesce(p_description, description),
    active = coalesce(p_active, active),
    updated_at = statement_timestamp()
  where id = p_id returning * into asset;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true, 'dll', to_jsonb(asset));
end;
$$;

create or replace function public.admin_delete_dll(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare removed public.dll_assets%rowtype;
begin
  delete from public.dll_assets where id = p_id returning * into removed;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  return jsonb_build_object('ok', true, 'storage_path', removed.storage_path);
end;
$$;

-- Legacy key gate kept for desktop compatibility.
create or replace function public.client_check_license(p_key text, p_hwid text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare license public.licenses%rowtype;
begin
  if p_key is null or char_length(p_key) = 0 or p_hwid is null or char_length(p_hwid) = 0 then
    return jsonb_build_object('valid', false, 'error', 'invalid_request');
  end if;
  select * into license from public.licenses where key = p_key;
  if not found then return jsonb_build_object('valid', false, 'error', 'unknown_key'); end if;
  if license.revoked then return jsonb_build_object('valid', false, 'error', 'revoked'); end if;
  if license.expires_at is not null and license.expires_at <= statement_timestamp() then
    return jsonb_build_object('valid', false, 'error', 'expired');
  end if;
  if license.hwid is not null and license.hwid <> p_hwid then
    return jsonb_build_object('valid', false, 'error', 'hwid_mismatch');
  end if;
  update public.licenses set hwid = coalesce(hwid, p_hwid), activated_at = coalesce(activated_at, statement_timestamp()),
    expires_at = case when expires_at is null and plan <> 'lifetime' then statement_timestamp() + make_interval(hours => duration_hours) else expires_at end,
    last_seen_at = statement_timestamp() where key = p_key returning * into license;
  return jsonb_build_object('valid', true, 'license', jsonb_build_object(
    'plan', license.plan, 'expires_at', license.expires_at, 'hwid', license.hwid, 'activated_at', license.activated_at
  ), 'license_id', license.id);
end;
$$;

create or replace function public.client_list_dlls(p_key text, p_hwid text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare gate jsonb;
begin
  gate := public.client_check_license(p_key, p_hwid);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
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

create or replace function public.client_list_dlls_for_license(p_license_id uuid, p_hwid_hash text, p_client_protocol integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare gate jsonb;
begin
  gate := public.validate_desktop_license(p_license_id, p_hwid_hash, p_client_protocol);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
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

create or replace function public.client_register_download_for_license(p_license_id uuid, p_hwid_hash text, p_client_protocol integer, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare gate jsonb; asset public.dll_assets%rowtype;
begin
  gate := public.validate_desktop_license(p_license_id, p_hwid_hash, p_client_protocol);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  update public.dll_assets set download_count = download_count + 1
  where id = p_id and active and status = 'ready' returning * into asset;
  if not found then return jsonb_build_object('valid', false, 'error', 'not_found'); end if;
  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

create or replace function public.client_register_download(p_key text, p_hwid text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare gate jsonb; asset public.dll_assets%rowtype;
begin
  gate := public.client_check_license(p_key, p_hwid);
  if coalesce((gate ->> 'valid')::boolean, false) is not true then return gate; end if;
  update public.dll_assets set download_count = download_count + 1
  where id = p_id and active and status = 'ready' returning * into asset;
  if not found then return jsonb_build_object('valid', false, 'error', 'not_found'); end if;
  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

revoke all on function public.admin_list_dlls() from public, anon, authenticated;
revoke all on function public.admin_create_dll(text,text,text,text,text,text,bigint,text,boolean) from public, anon, authenticated;
revoke all on function public.admin_finalize_dll(uuid,bigint,text) from public, anon, authenticated;
revoke all on function public.admin_update_dll(uuid,text,text,text,text,boolean) from public, anon, authenticated;
revoke all on function public.admin_delete_dll(uuid) from public, anon, authenticated;
revoke all on function public.client_check_license(text,text) from public, anon, authenticated;
revoke all on function public.client_list_dlls(text,text) from public, anon, authenticated;
revoke all on function public.client_register_download(text,text,uuid) from public, anon, authenticated;
revoke all on function public.client_list_dlls_for_license(uuid,text,integer) from public, anon, authenticated;
revoke all on function public.client_register_download_for_license(uuid,text,integer,uuid) from public, anon, authenticated;

grant execute on function public.admin_list_dlls() to service_role;
grant execute on function public.admin_create_dll(text,text,text,text,text,text,bigint,text,boolean) to service_role;
grant execute on function public.admin_finalize_dll(uuid,bigint,text) to service_role;
grant execute on function public.admin_update_dll(uuid,text,text,text,text,boolean) to service_role;
grant execute on function public.admin_delete_dll(uuid) to service_role;
grant execute on function public.client_check_license(text,text) to service_role;
grant execute on function public.client_list_dlls(text,text) to service_role;
grant execute on function public.client_register_download(text,text,uuid) to service_role;
grant execute on function public.client_list_dlls_for_license(uuid,text,integer) to service_role;
grant execute on function public.client_register_download_for_license(uuid,text,integer,uuid) to service_role;

notify pgrst, 'reload schema';
