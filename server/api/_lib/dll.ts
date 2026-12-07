import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isRecord,
  logApiFailure,
  readClientProtocol,
  validAdminSecret,
  validAdminSession,
  type ApiRequest,
  type ApiResponse,
} from './license.js';
import { hashHwid, isValidHwid, normalizeHwid } from './hwid.js';

const BUCKET = 'dlls';
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
const CLIENT_URL_TTL_SECONDS = 60 * 60;
const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

type HandlerOptions = {
  client: RpcClient;
  storage: SupabaseClient['storage'];
  env: NodeJS.ProcessEnv;
};

type RateLimiter = { limit: (identifier: string) => Promise<{ success: boolean }> };

type ClientHandlerOptions = HandlerOptions & { rateLimiter?: RateLimiter };

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  return res.status(status).json(body);
}

function safeFileName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const base = value.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned || cleaned.length > 120) return null;
  return cleaned.toLowerCase().endsWith('.dll') ? cleaned : `${cleaned}.dll`;
}

function readText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function readCredentials(req: ApiRequest):
  | { kind: 'legacy'; key: string; hwid: string }
  | { kind: 'account'; licenseId: string; hwid: string }
  | null {
  if (!isRecord(req.body) || typeof req.body.hwid !== 'string') return null;
  const hwid = normalizeHwid(req.body.hwid);
  if (!isValidHwid(hwid)) return null;

  if (typeof req.body.license_id === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.body.license_id)) {
    return { kind: 'account', licenseId: req.body.license_id, hwid };
  }

  if (typeof req.body.key === 'string' && req.body.key.length > 0 && req.body.key.length <= 128) {
    return { kind: 'legacy', key: req.body.key, hwid };
  }
  return null;
}

function publicDll(row: Record<string, unknown>, downloadUrl?: string | null) {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    game: row.game,
    description: row.description,
    file_name: row.file_name,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    downloads: row.download_count,
    updated_at: row.updated_at,
    ...(downloadUrl ? { download_url: downloadUrl } : {}),
  };
}

export function createDllAdminHandlers({ client, storage, env }: HandlerOptions) {
  const list = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    const { data, error } = await client.rpc('admin_list_dlls', {});
    if (error) {
      logApiFailure(req, '/api/admin/dlls', 'admin_list_dlls RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { dlls: data ?? [] });
  };

  const create = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    if (!isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });

    const name = readText(req.body.name, 120);
    const fileName = safeFileName(req.body.file_name);
    const sizeBytes = Number(req.body.size_bytes ?? 0);
    if (!name || !fileName || !Number.isFinite(sizeBytes) || sizeBytes < 0 || sizeBytes > MAX_UPLOAD_BYTES) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const storagePath = `library/${randomUUID()}/${fileName}`;
    const { data, error } = await client.rpc('admin_create_dll', {
      p_name: name,
      p_version: readText(req.body.version, 40) || '1.0.0',
      p_game: readText(req.body.game, 80) || 'universal',
      p_description: readText(req.body.description, 600),
      p_file_name: fileName,
      p_storage_path: storagePath,
      p_size_bytes: Math.trunc(sizeBytes),
      p_sha256: typeof req.body.sha256 === 'string' ? req.body.sha256.slice(0, 64) : '',
      p_active: req.body.active !== false,
    });
    if (error) {
      logApiFailure(req, '/api/admin/dlls', 'admin_create_dll RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) return send(res, 400, { error: 'invalid_request' });

    const signed = await storage.from(BUCKET).createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data) {
      logApiFailure(req, '/api/admin/dlls', 'createSignedUploadUrl', signed.error);
      return send(res, 500, { error: 'storage_unavailable' });
    }

    return send(res, 201, {
      dll: (result.dll as Record<string, unknown>) ?? null,
      upload: {
        path: storagePath,
        token: signed.data.token,
        url: signed.data.signedUrl,
      },
    });
  };

  const update = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'PATCH') {
      res.setHeader('Allow', 'PATCH');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    const id = typeof req.query?.id === 'string' ? req.query.id : null;
    if (!id || !isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });

    const name = readText(req.body.name, 120);
    if (!name) return send(res, 400, { error: 'invalid_request' });

    const { data, error } = await client.rpc('admin_update_dll', {
      p_id: id,
      p_name: name,
      p_version: readText(req.body.version, 40),
      p_game: readText(req.body.game, 80),
      p_description: readText(req.body.description, 600),
      p_active: typeof req.body.active === 'boolean' ? req.body.active : null,
    });
    if (error) {
      logApiFailure(req, '/api/admin/dlls/[id]', 'admin_update_dll RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, 404, { error: result.error === 'not_found' ? 'not_found' : 'invalid_request' });
    }
    return send(res, 200, { dll: result.dll });
  };

  const finalize = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    const id = typeof req.query?.id === 'string' ? req.query.id : null;
    if (!id) return send(res, 400, { error: 'invalid_request' });
    const body = isRecord(req.body) ? req.body : {};
    const sizeBytes = Number(body.size_bytes ?? 0);
    const sha256 = typeof body.sha256 === 'string' ? body.sha256.slice(0, 64) : '';

    const { data, error } = await client.rpc('admin_finalize_dll', {
      p_id: id,
      p_size_bytes: Number.isFinite(sizeBytes) ? Math.trunc(sizeBytes) : 0,
      p_sha256: sha256,
    });
    if (error) {
      logApiFailure(req, '/api/admin/dlls/[id]', 'admin_finalize_dll RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, 404, { error: result.error === 'not_found' ? 'not_found' : 'invalid_request' });
    }
    return send(res, 200, { dll: result.dll });
  };

  const remove = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'DELETE') {
      res.setHeader('Allow', 'DELETE');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    const id = typeof req.query?.id === 'string' ? req.query.id : null;
    if (!id) return send(res, 400, { error: 'invalid_request' });

    const { data, error } = await client.rpc('admin_delete_dll', { p_id: id });
    if (error) {
      logApiFailure(req, '/api/admin/dlls/[id]', 'admin_delete_dll RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) return send(res, 404, { error: 'not_found' });

    if (typeof result.storage_path === 'string' && result.storage_path) {
      const removed = await storage.from(BUCKET).remove([result.storage_path]);
      if (removed.error) logApiFailure(req, '/api/admin/dlls/[id]', 'storage remove', removed.error);
    }
    return send(res, 200, { deleted: true });
  };

  return { list, create, update, finalize, remove };
}

export function createDllClientHandlers({ client, storage, env, rateLimiter }: ClientHandlerOptions) {
  const list = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { valid: false, error: 'method_not_allowed' });
    }
    const credentials = readCredentials(req);
    if (!credentials) return send(res, 400, { valid: false, error: 'invalid_request' });

    if (rateLimiter) {
      const forwarded = req.headers['x-forwarded-for'];
      const identifier = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : 'unknown';
      const limit = await rateLimiter.limit(identifier);
      if (!limit.success) return send(res, 429, { valid: false, error: 'rate_limited' });
    }

    const hwidSecret = env.HWID_HASH_SECRET;
    if (credentials.kind === 'account' && !hwidSecret) {
      return send(res, 503, { valid: false, error: 'account_not_configured' });
    }

    const { data, error } = credentials.kind === 'account'
      ? await client.rpc('client_list_dlls_for_license', {
          p_license_id: credentials.licenseId,
          p_hwid_hash: hashHwid(credentials.hwid, hwidSecret as string),
          p_client_protocol: readClientProtocol(req),
        })
      : await client.rpc('client_list_dlls', {
          p_key: credentials.key,
          p_hwid: credentials.hwid,
        });
    if (error) {
      logApiFailure(req, '/api/dlls', 'client_list_dlls RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.valid !== true) {
      return send(res, 200, { valid: false, error: typeof result.error === 'string' ? result.error : 'invalid_license' });
    }

    const rows = Array.isArray(result.dlls) ? result.dlls as Record<string, unknown>[] : [];
    const dlls = await Promise.all(rows.map(async (row) => {
      const path = typeof row.storage_path === 'string' ? row.storage_path : '';
      const signed = path ? await storage.from(BUCKET).createSignedUrl(path, CLIENT_URL_TTL_SECONDS) : null;
      return publicDll(row, signed?.data?.signedUrl ?? null);
    }));

    return send(res, 200, { valid: true, license: result.license ?? null, dlls });
  };

  const download = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { valid: false, error: 'method_not_allowed' });
    }
    const credentials = readCredentials(req);
    const id = isRecord(req.body) && typeof req.body.id === 'string' ? req.body.id : null;
    if (!credentials || !id) return send(res, 400, { valid: false, error: 'invalid_request' });

    const hwidSecret = env.HWID_HASH_SECRET;
    if (credentials.kind === 'account' && !hwidSecret) {
      return send(res, 503, { valid: false, error: 'account_not_configured' });
    }

    const { data, error } = credentials.kind === 'account'
      ? await client.rpc('client_register_download_for_license', {
          p_license_id: credentials.licenseId,
          p_hwid_hash: hashHwid(credentials.hwid, hwidSecret as string),
          p_client_protocol: readClientProtocol(req),
          p_id: id,
        })
      : await client.rpc('client_register_download', {
          p_key: credentials.key,
          p_hwid: credentials.hwid,
          p_id: id,
        });
    if (error) {
      logApiFailure(req, '/api/dlls/download', 'client_register_download RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.valid !== true || typeof result.storage_path !== 'string') {
      return send(res, 200, { valid: false, error: typeof result.error === 'string' ? result.error : 'not_found' });
    }

    const signed = await storage.from(BUCKET).createSignedUrl(result.storage_path, DOWNLOAD_URL_TTL_SECONDS);
    if (signed.error || !signed.data) {
      logApiFailure(req, '/api/dlls/download', 'createSignedUrl', signed.error);
      return send(res, 500, { valid: false, error: 'storage_unavailable' });
    }

    return send(res, 200, {
      valid: true,
      url: signed.data.signedUrl,
      file_name: result.file_name ?? null,
      expires_in: DOWNLOAD_URL_TTL_SECONDS,
    });
  };

  return { list, download };
}
