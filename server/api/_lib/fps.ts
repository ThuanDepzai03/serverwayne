import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  readClientProtocol,
  isRecord,
  logApiFailure,
  validAdminSecret,
  validAdminSession,
  type ApiRequest,
  type ApiResponse,
} from './license.js';
import { hashHwid, isValidHwid, normalizeHwid } from './hwid.js';

const BUCKET = 'fps-app';
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

type HandlerOptions = {
  client: RpcClient;
  storage: SupabaseClient['storage'];
  env: NodeJS.ProcessEnv;
  rateLimiter?: { limit: (identifier: string) => Promise<{ success: boolean }> };
};

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  return res.status(status).json(body);
}

function readText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeExeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const base = value.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned || cleaned.length > 120 || !cleaned.toLowerCase().endsWith('.exe')) return null;
  return `${cleaned.slice(0, -4)}.exe`;
}

function validSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function publicRelease(row: Record<string, unknown>, downloadUrl: string) {
  return {
    version: row.version,
    release_notes: row.release_notes,
    file_name: row.file_name,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    updated_at: row.updated_at,
    download_url: downloadUrl,
  };
}

export function createFpsHandlers({ client, storage, env, rateLimiter }: HandlerOptions) {
  const list = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    const { data, error } = await client.rpc('admin_list_fps_releases', {});
    if (error) {
      logApiFailure(req, '/api/admin/fps', 'admin_list_fps_releases RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { releases: Array.isArray(data) ? data : [] });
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

    const version = readText(req.body.version, 40);
    const releaseNotes = readText(req.body.release_notes, 1000);
    const fileName = safeExeName(req.body.file_name);
    const sizeBytes = Number(req.body.size_bytes);
    const sha256 = req.body.sha256;
    if (
      !version || !fileName ||
      !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_UPLOAD_BYTES ||
      !validSha256(sha256)
    ) return send(res, 400, { error: 'invalid_request' });

    const storagePath = `releases/${randomUUID()}/${fileName}`;
    const { data, error } = await client.rpc('admin_create_fps_release', {
      p_version: version,
      p_release_notes: releaseNotes,
      p_file_name: fileName,
      p_storage_path: storagePath,
      p_size_bytes: sizeBytes,
      p_sha256: sha256,
    });
    if (error) {
      logApiFailure(req, '/api/admin/fps', 'admin_create_fps_release RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true || !isRecord(result.release) || typeof result.release.id !== 'string') {
      return send(res, 400, { error: 'invalid_request' });
    }

    const signed = await storage.from(BUCKET).createSignedUploadUrl(storagePath);
    if (signed.error || !signed.data) {
      logApiFailure(req, '/api/admin/fps', 'createSignedUploadUrl', signed.error);
      const cleanup = await client.rpc('admin_delete_fps_release', { p_id: result.release.id });
      if (cleanup.error) logApiFailure(req, '/api/admin/fps', 'cleanup pending release', cleanup.error);
      return send(res, 500, { error: 'storage_unavailable' });
    }

    return send(res, 201, {
      release: result.release,
      upload: {
        path: storagePath,
        token: signed.data.token,
      },
    });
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
    if (!id || !isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });
    const sizeBytes = Number(req.body.size_bytes);
    const sha256 = req.body.sha256;
    if (!Number.isSafeInteger(sizeBytes) || !validSha256(sha256)) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const { data, error } = await client.rpc('admin_finalize_fps_release', {
      p_id: id,
      p_size_bytes: sizeBytes,
      p_sha256: sha256,
    });
    if (error) {
      logApiFailure(req, '/api/admin/fps/[id]', 'admin_finalize_fps_release RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, result.error === 'not_found' ? 404 : 400, {
        error: result.error === 'not_found' ? 'not_found' : 'invalid_request',
      });
    }
    return send(res, 200, { release: result.release });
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

    const { data, error } = await client.rpc('admin_delete_fps_release', { p_id: id });
    if (error) {
      logApiFailure(req, '/api/admin/fps/[id]', 'admin_delete_fps_release RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, 404, { error: 'not_found_or_active' });
    }

    if (typeof result.storage_path === 'string' && result.storage_path) {
      const removed = await storage.from(BUCKET).remove([result.storage_path]);
      if (removed.error) {
        logApiFailure(req, '/api/admin/fps/[id]', 'storage remove', removed.error);
        return send(res, 500, { error: 'storage_cleanup_failed' });
      }
    }
    return send(res, 200, { deleted: true });
  };

  const latest = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }

    if (!isRecord(req.body) ||
        typeof req.body.hwid !== 'string' ||
        !isValidHwid(req.body.hwid)) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const licenseId = req.body.license_id;
    const key = req.body.key;
    const isAccountLicense = typeof licenseId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(licenseId);
    const isLegacyKey = typeof key === 'string' && key.length > 0 && key.length <= 128;
    if (isAccountLicense === isLegacyKey) return send(res, 400, { error: 'invalid_request' });

    if (rateLimiter) {
      const forwarded = req.headers['x-forwarded-for'];
      const identifier = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : 'unknown';
      const limit = await rateLimiter.limit(identifier);
      if (!limit.success) return send(res, 429, { error: 'rate_limited' });
    }

    const rawHwid = req.body.hwid;
    const hwid = normalizeHwid(rawHwid);
    let gate: { data: unknown; error: unknown };
    if (isAccountLicense) {
      if (!env.HWID_HASH_SECRET) {
        logApiFailure(req, '/api/fps/latest', 'configuration', new Error('HWID_HASH_SECRET is missing'));
        return send(res, 500, { error: 'internal_error' });
      }
      gate = await client.rpc('validate_desktop_license', {
        p_license_id: licenseId,
        p_hwid_hash: hashHwid(hwid, env.HWID_HASH_SECRET),
        p_client_protocol: readClientProtocol(req),
      });
    } else {
      gate = await client.rpc('client_check_license', {
        p_key: key,
        p_hwid: rawHwid,
      });
    }
    if (gate.error) {
      logApiFailure(req, '/api/fps/latest', 'license validation RPC', gate.error);
      return send(res, 500, { error: 'internal_error' });
    }
    const licenseResult = isRecord(gate.data) ? gate.data : {};
    if (licenseResult.valid !== true) {
      return send(res, 403, {
        valid: false,
        error: typeof licenseResult.error === 'string' ? licenseResult.error : 'license_inactive',
      });
    }

    const { data, error } = await client.rpc('client_latest_fps_release', {});
    if (error) {
      logApiFailure(req, '/api/fps/latest', 'client_latest_fps_release RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    const release = isRecord(result.release) ? result.release : null;
    if (result.available !== true || !release || typeof release.storage_path !== 'string') {
      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, { valid: true, available: false });
    }

    const signed = await storage.from(BUCKET).createSignedUrl(release.storage_path, DOWNLOAD_URL_TTL_SECONDS);
    if (signed.error || !signed.data) {
      logApiFailure(req, '/api/fps/latest', 'createSignedUrl', signed.error);
      return send(res, 503, { error: 'storage_unavailable' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { valid: true, available: true, release: publicRelease(release, signed.data.signedUrl) });
  };

  return { list, create, finalize, remove, latest };
}
