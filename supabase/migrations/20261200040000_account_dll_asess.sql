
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
  if coalesce((gate ->> 'valid')::boolean, false) is not true then
    return gate;
  end if;

  return jsonb_build_object(
    'valid', true,
    'license', jsonb_build_object(
      'plan', gate -> 'license' ->> 'plan',
      'expires_at', gate -> 'license' ->> 'expires_at'
    ),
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
  if coalesce((gate ->> 'valid')::boolean, false) is not true then
    return gate;
  end if;

  update public.dll_assets
  set download_count = download_count + 1
  where id = p_id and active and status = 'ready'
  returning * into asset;

  if not found then
    return jsonb_build_object('valid', false, 'error', 'not_found');
  end if;

  return jsonb_build_object('valid', true, 'storage_path', asset.storage_path, 'file_name', asset.file_name);
end;
$$;

revoke all on function public.client_list_dlls_for_license(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.client_register_download_for_license(uuid, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.client_list_dlls_for_license(uuid, text, integer) to service_role;
grant execute on function public.client_register_download_for_license(uuid, text, integer, uuid) to service_role;

notify pgrst, 'reload schema';
