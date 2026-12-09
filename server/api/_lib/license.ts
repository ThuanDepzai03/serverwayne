import { createHmac, createPrivateKey, createPublicKey, randomBytes, sign, timingSafeEqual } from 'node:crypto';
import { decryptHwid, encryptHwid, hashHwid, isValidHwid, normalizeHwid } from './hwid.js';

export type ApiRequest = {
  method?: string;
  url?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  headers: {
    authorization?: string | string[];
    cookie?: string | string[];
    'x-forwarded-for'?: string | string[];
    'x-vercel-id'?: string | string[];
  };
};

export type ApiResponse = {
  status: (code: number) => ApiResponse;
  json: (body: Record<string, unknown>) => unknown;
  setHeader: (name: string, value: string) => unknown;
};

type Plan = 'trial' | 'hour' | 'day' | 'week' | 'month' | 'year' | 'lifetime';
type ManagedPlan = Plan;

type LicenseRow = {
  key: string;
  hwid: string | null;
  plan: Plan;
  duration_hours: number;
  expires_at: string | null;
  activated_at: string | null;
  revoked: boolean;
  created_at: string;
};

type RpcResult = { data: unknown; error: unknown };

export type LicenseClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<RpcResult>;
  from: (table: string) => {
    insert: (values: Record<string, unknown>) => {
      select: (columns: string) => {
        single: () => Promise<{ data: LicenseRow | null; error: unknown }>;
      };
    };
  };
};

type RateLimiter = { limit: (identifier: string) => Promise<{ success: boolean }> };

type HandlerOptions = {
  client: LicenseClient;
  env: NodeJS.ProcessEnv;
  rateLimiter?: RateLimiter;
};

type SessionHandlerOptions = {
  env: NodeJS.ProcessEnv;
  rateLimiter?: RateLimiter;
};

const ADMIN_SESSION_COOKIE = 'license_admin_session';
const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  return res.status(status).json(body);
}

export function logApiFailure(req: ApiRequest, route: string, stage: string, error: unknown) {
  const requestId = req.headers['x-vercel-id'];
  const errorInfo = error instanceof Error
    ? { name: error.name }
    : isRecord(error)
      ? {
          name: typeof error.name === 'string' ? error.name : undefined,
          code: typeof error.code === 'string' ? error.code : undefined,
        }
      : { name: 'UnknownError' };
  const normalizedRequestId = Array.isArray(requestId) ? requestId[0] : requestId;
  console.error(JSON.stringify({
    event: 'license_api_failure',
    route,
    stage,
    request_id: typeof normalizedRequestId === 'string' ? normalizedRequestId : undefined,
    error: errorInfo,
  }));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCredentials(req: ApiRequest): { key: string; hwid: string } | null {
  if (!isRecord(req.body)) return null;
  const { key, hwid } = req.body;
  if (
    typeof key !== 'string' || key.length < 1 || key.length > 128 ||
    typeof hwid !== 'string' || !isValidHwid(hwid)
  ) return null;
  return { key, hwid: normalizeHwid(hwid) };
}

export function readClientProtocol(req: ApiRequest): number {
  return isRecord(req.body) && req.body.client_protocol === 2 ? 2 : 1;
}

function isClientUpdateRequired(value: unknown): boolean {
  return isRecord(value) && value.error === 'client_update_required';
}

function signLicense(row: LicenseRow, privateKeyPem: string) {
  const signedPayload = JSON.stringify([row.key, row.hwid, row.plan, row.expires_at]);
  const privateKey = createPrivateKey(privateKeyPem.replace(/\\n/g, '\n'));
  const signature = sign(null, Buffer.from(signedPayload, 'utf8'), privateKey).toString('base64');
  return { signedPayload, signature };
}

function withSignature(data: unknown, privateKeyPem: string, hwid: string): Record<string, unknown> | null {
  if (!isRecord(data) || data.valid !== true || !isRecord(data.license)) return null;
  const license = { ...data.license, hwid } as unknown as LicenseRow;
  const { signedPayload, signature } = signLicense(license, privateKeyPem);
  return {
    valid: true,
    key: license.key,
    hwid: license.hwid,
    plan: license.plan,
    expires_at: license.expires_at,
    lifetime: license.plan === 'lifetime',
    signed_payload: signedPayload,
    signature,
  };
}

async function captureHwidValue(
  client: LicenseClient,
  req: ApiRequest,
  route: string,
  data: unknown,
  hwid: string,
  secret: string,
): Promise<boolean> {
  if (!isRecord(data) || !isRecord(data.license) || typeof data.license.id !== 'string') {
    logApiFailure(req, route, 'HWID binding identity', new Error('License ID is missing'));
    return false;
  }
  const { data: result, error } = await client.rpc('admin_capture_hwid_value', {
    p_license_id: data.license.id,
    p_hwid_hash: hashHwid(hwid, secret),
    p_hwid_encrypted: encryptHwid(hwid, secret),
  });
  if (error) {
    logApiFailure(req, route, 'admin_capture_hwid_value RPC', error);
    return false;
  }
  if (!isRecord(result) || result.ok !== true) {
    logApiFailure(req, route, 'admin_capture_hwid_value RPC', new Error('HWID binding was not found'));
    return false;
  }
  return true;
}

export function validAdminSecret(req: ApiRequest, expected: string | undefined): boolean {
  const authorization = req.headers.authorization;
  if (!expected || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return false;
  }
  const supplied = Buffer.from(authorization.slice(7));
  const configured = Buffer.from(expected);
  return supplied.length === configured.length && timingSafeEqual(supplied, configured);
}

function secureStringEquals(suppliedValue: string, expectedValue: string | undefined): boolean {
  if (!expectedValue) return false;
  const supplied = Buffer.from(suppliedValue);
  const expected = Buffer.from(expectedValue);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function adminSessionSignature(expiresAt: string, secret: string): string {
  return createHmac('sha256', secret).update(`admin-session:${expiresAt}`).digest('base64url');
}

function readAdminSession(req: ApiRequest): string | null {
  const cookieHeader = req.headers.cookie;
  if (typeof cookieHeader !== 'string') return null;
  const cookie = cookieHeader.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${ADMIN_SESSION_COOKIE}=`));
  return cookie?.slice(ADMIN_SESSION_COOKIE.length + 1) ?? null;
}

export function validAdminSession(req: ApiRequest, secret: string | undefined): boolean {
  if (!secret) return false;
  const token = readAdminSession(req);
  if (!token) return false;
  const [expiresAt, suppliedSignature, extra] = token.split('.');
  if (!expiresAt || !suppliedSignature || extra !== undefined) return false;
  const expiresAtSeconds = Number(expiresAt);
  if (!Number.isSafeInteger(expiresAtSeconds) || expiresAtSeconds <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(adminSessionSignature(expiresAt, secret));
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function authorizeAdminRequest(
  req: ApiRequest,
  res: ApiResponse,
  env: NodeJS.ProcessEnv,
): boolean {
  if (validAdminSecret(req, env.ADMIN_SECRET) || validAdminSession(req, env.ADMIN_SECRET)) return true;
  send(res, 401, { error: 'unauthorized' });
  return false;
}

function setAdminSessionCookie(res: ApiResponse, env: NodeJS.ProcessEnv, value: string) {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${ADMIN_SESSION_TTL_SECONDS}${secure}`,
  );
  res.setHeader('Cache-Control', 'no-store');
}

function requestIdentifier(req: ApiRequest): string {
  const forwardedFor = req.headers['x-forwarded-for'];
  return typeof forwardedFor === 'string' ? forwardedFor.split(',')[0].trim() : 'unknown';
}

function methodNotAllowed(req: ApiRequest, res: ApiResponse): boolean {
  if (req.method === 'POST') return false;
  res.setHeader('Allow', 'POST');
  send(res, 405, { error: 'method_not_allowed' });
  return true;
}

export function createLicenseSigningPublicKeyHandler({ env }: { env: NodeJS.ProcessEnv }) {
  return async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }

    if (!env.LICENSE_SIGNING_PRIVATE_KEY) {
      logApiFailure(
        req,
        '/api/license/signing-public-key',
        'configuration',
        new Error('LICENSE_SIGNING_PRIVATE_KEY is missing'),
      );
      return send(res, 500, { error: 'internal_error' });
    }

    try {
      const privateKey = createPrivateKey(env.LICENSE_SIGNING_PRIVATE_KEY.replace(/\\n/g, '\n'));
      const publicKey = createPublicKey(privateKey);
      if (publicKey.asymmetricKeyType !== 'ed25519') {
        throw new Error('LICENSE_SIGNING_PRIVATE_KEY must be an Ed25519 key');
      }

      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, {
        algorithm: 'Ed25519',
        public_key_pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      });
    } catch (error) {
      logApiFailure(req, '/api/license/signing-public-key', 'public key derivation', error);
      return send(res, 500, { error: 'internal_error' });
    }
  };
}

export function createLicenseHandlers({ client, env, rateLimiter }: HandlerOptions) {
  const activate = async (req: ApiRequest, res: ApiResponse) => {
    if (methodNotAllowed(req, res)) return;
    if (!env.LICENSE_SIGNING_PRIVATE_KEY) {
      logApiFailure(req, '/api/activate', 'configuration', new Error('LICENSE_SIGNING_PRIVATE_KEY is missing'));
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (!env.HWID_HASH_SECRET) {
      logApiFailure(req, '/api/activate', 'configuration', new Error('HWID_HASH_SECRET is missing'));
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    const credentials = readCredentials(req);
    if (!credentials) return send(res, 400, { valid: false, error: 'invalid_request' });

    if (rateLimiter) {
      const limit = await rateLimiter.limit(requestIdentifier(req));
      if (!limit.success) return send(res, 429, { valid: false, error: 'rate_limited' });
    }

    const { data, error } = await client.rpc('activate_license', {
      p_key: credentials.key,
      p_hwid_hash: hashHwid(credentials.hwid, env.HWID_HASH_SECRET),
      p_client_protocol: readClientProtocol(req),
    });
    if (error) {
      logApiFailure(req, '/api/activate', 'activate_license RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (isClientUpdateRequired(data)) {
      return send(res, 426, { valid: false, error: 'client_update_required' });
    }
    const signed = withSignature(data, env.LICENSE_SIGNING_PRIVATE_KEY, credentials.hwid);
    if (!signed) return send(res, 200, { valid: false });
    await captureHwidValue(client, req, '/api/activate', data, credentials.hwid, env.HWID_HASH_SECRET);
    return send(res, 200, signed);
  };

  const validate = async (req: ApiRequest, res: ApiResponse) => {
    if (methodNotAllowed(req, res)) return;
    if (!env.LICENSE_SIGNING_PRIVATE_KEY) {
      logApiFailure(req, '/api/validate', 'configuration', new Error('LICENSE_SIGNING_PRIVATE_KEY is missing'));
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (!env.HWID_HASH_SECRET) {
      logApiFailure(req, '/api/validate', 'configuration', new Error('HWID_HASH_SECRET is missing'));
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    const credentials = readCredentials(req);
    if (!credentials) return send(res, 400, { valid: false, error: 'invalid_request' });

    const { data, error } = await client.rpc('validate_license', {
      p_key: credentials.key,
      p_hwid_hash: hashHwid(credentials.hwid, env.HWID_HASH_SECRET),
      p_client_protocol: readClientProtocol(req),
    });
    if (error) {
      logApiFailure(req, '/api/validate', 'validate_license RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (isClientUpdateRequired(data)) {
      return send(res, 426, { valid: false, error: 'client_update_required' });
    }
    const signed = withSignature(data, env.LICENSE_SIGNING_PRIVATE_KEY, credentials.hwid);
    if (!signed) return send(res, 200, { valid: false });
    await captureHwidValue(client, req, '/api/validate', data, credentials.hwid, env.HWID_HASH_SECRET);
    return send(res, 200, signed);
  };

  const createKey = async (req: ApiRequest, res: ApiResponse) => {
    if (methodNotAllowed(req, res)) return;
    if (!validAdminSecret(req, env.ADMIN_SECRET) && !validAdminSession(req, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }
    if (!isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });

    const plan = req.body.plan;
    const durationHours = req.body.duration_hours ?? (plan === 'trial' ? 72 : undefined);
    const supportedPlans = ['trial', 'hour', 'day', 'week', 'month', 'year', 'lifetime'];
    const isLifetime = plan === 'lifetime';
    const validDuration = typeof durationHours === 'number' &&
      Number.isSafeInteger(durationHours) &&
      durationHours > 0 &&
      durationHours <= 876000;
    if (
      typeof plan !== 'string' ||
      !supportedPlans.includes(plan) ||
      (!isLifetime && !validDuration) ||
      (isLifetime && durationHours !== undefined && durationHours !== 0)
    ) return send(res, 400, { error: 'invalid_request' });

    const key = randomBytes(24).toString('base64url');
    const { data, error } = await client.from('licenses').insert({
      key,
      plan,
      duration_hours: isLifetime ? 0 : durationHours,
    }).select('key').single();
    if (error || !data) return send(res, 500, { error: 'internal_error' });
    return send(res, 201, { key: data.key, plan });
  };

  return { activate, validate, createKey };
}

export function createAdminSessionHandlers({ env, rateLimiter }: SessionHandlerOptions) {
  const login = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (rateLimiter && !(await rateLimiter.limit(requestIdentifier(req))).success) {
      return send(res, 429, { error: 'rate_limited' });
    }
    if (!isRecord(req.body) || typeof req.body.secret !== 'string' ||
        !secureStringEquals(req.body.secret, env.ADMIN_SECRET)) {
      return send(res, 401, { error: 'unauthorized' });
    }

    const expiresAt = String(Math.floor(Date.now() / 1000) + ADMIN_SESSION_TTL_SECONDS);
    const token = `${expiresAt}.${adminSessionSignature(expiresAt, env.ADMIN_SECRET as string)}`;
    setAdminSessionCookie(res, env, token);
    return send(res, 200, { authenticated: true });
  };

  const session = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { authenticated: validAdminSession(req, env.ADMIN_SECRET) });
  };

  const logout = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${ADMIN_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=0${secure}`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { authenticated: false });
  };

  return { login, session, logout };
}

function isManagedPlan(value: unknown): value is ManagedPlan {
  return value === 'trial' || value === 'hour' || value === 'day' || value === 'week' ||
    value === 'month' || value === 'year' || value === 'lifetime';
}

function getRouteKey(req: ApiRequest): string | null {
  const key = req.query?.key;
  return typeof key === 'string' && key.length > 0 && key.length <= 128 ? key : null;
}

type AdminLicenseHandlerOptions = {
  client: LicenseClient;
  env: NodeJS.ProcessEnv;
};

export function createAdminLicenseHandlers({ client, env }: AdminLicenseHandlerOptions) {
  const list = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const { data, error } = await client.rpc('admin_list_licenses', {});
    if (error) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, { licenses: data ?? [] });
  };

  const listHwidBindings = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const { data, error } = await client.rpc('admin_list_hwid_bindings', {});
    if (error) {
      logApiFailure(req, '/api/admin/devices', 'admin_list_hwid_bindings RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const hwidHashSecret = env.HWID_HASH_SECRET;
    if (!hwidHashSecret) {
      logApiFailure(req, '/api/admin/devices', 'configuration', new Error('HWID_HASH_SECRET is missing'));
      return send(res, 500, { error: 'internal_error' });
    }
    try {
      const bindings = Array.isArray(data) ? data.map((binding) => {
        if (!isRecord(binding)) return binding;
        const { hwid_encrypted: encrypted, ...safeBinding } = binding;
        return {
          ...safeBinding,
          hwid_value: typeof encrypted === 'string' ? decryptHwid(encrypted, hwidHashSecret) : null,
        };
      }) : [];
      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, { bindings });
    } catch (error) {
      logApiFailure(req, '/api/admin/devices', 'HWID decryption', error);
      return send(res, 500, { error: 'internal_error' });
    }
  };

  const create = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    if (!isRecord(req.body) || !isManagedPlan(req.body.plan)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    const plan = req.body.plan;
    const edition = req.body.edition === undefined ? 'external' : req.body.edition;
    const durationMinutes = plan === 'lifetime' ? 0 : req.body.duration_minutes !== undefined
      ? req.body.duration_minutes
      : Number.isSafeInteger(req.body.duration_hours) ? Number(req.body.duration_hours) * 60 : undefined;
    if (edition !== 'external' && edition !== 'internal' && edition !== 'both') {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (plan !== 'lifetime' &&
        (!Number.isSafeInteger(durationMinutes) || Number(durationMinutes) < 1 || Number(durationMinutes) > 52560000)) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const key = randomBytes(24).toString('base64url');
    const { data, error } = await client.rpc('admin_create_license', {
      p_key: key,
      p_plan: plan,
      p_duration_minutes: durationMinutes,
      p_edition: edition,
    });
    if (error || !data) return send(res, 500, { error: 'internal_error' });
    return send(res, 201, { license: data });
  };

  const update = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'PATCH') {
      res.setHeader('Allow', 'PATCH');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const key = getRouteKey(req);
    if (!key || !isRecord(req.body) || !isManagedPlan(req.body.plan) ||
        typeof req.body.revoked !== 'boolean' ||
        (!Number.isSafeInteger(req.body.max_hwid_count) || Number(req.body.max_hwid_count) < -1 ||
          Number(req.body.max_hwid_count) > 10000)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    const plan = req.body.plan;
    const durationMinutes = plan === 'lifetime' ? 0 : req.body.duration_minutes !== undefined
      ? req.body.duration_minutes
      : Number.isSafeInteger(req.body.duration_hours) ? Number(req.body.duration_hours) * 60 : undefined;
    if (plan !== 'lifetime' &&
        (!Number.isSafeInteger(durationMinutes) || Number(durationMinutes) < 1 || Number(durationMinutes) > 52560000)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    let expiresAt: string | null = null;
    if (plan !== 'lifetime') {
      if (typeof req.body.expires_at === 'string' && !Number.isNaN(Date.parse(req.body.expires_at))) {
        expiresAt = new Date(req.body.expires_at).toISOString();
      } else if (req.body.expires_at !== null) {
        return send(res, 400, { error: 'invalid_request' });
      }
    }

    const { data, error } = await client.rpc('admin_update_license_minutes', {
      p_key: key,
      p_plan: plan,
      p_duration_minutes: durationMinutes,
      p_expires_at: expiresAt,
      p_revoked: req.body.revoked,
      p_max_hwid_count: Number(req.body.max_hwid_count),
    });
    if (error) return send(res, 500, { error: 'internal_error' });
    if (!data) return send(res, 404, { error: 'not_found' });
    return send(res, 200, { license: data });
  };

  const audit = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const key = getRouteKey(req);
    if (!key) return send(res, 400, { error: 'invalid_request' });
    const { data, error } = await client.rpc('admin_list_license_audit', { p_key: key });
    if (error) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, { history: data ?? [] });
  };

  const listOrders = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const { data, error } = await client.rpc('admin_list_purchase_orders', {});
    if (error) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, { orders: data ?? [] });
  };

  const reviewOrder = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    const id = req.query?.id;
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id) ||
        !isRecord(req.body) ||
        (req.body.action !== 'approve' && req.body.action !== 'reject')) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const key = req.body.action === 'approve' ? randomBytes(24).toString('base64url') : null;
    const { data, error } = await client.rpc('admin_review_purchase_order', {
      p_order_id: id,
      p_approved: req.body.action === 'approve',
      p_key: key,
    });
    if (error) {
      const message = isRecord(error) && typeof error.message === 'string' ? error.message : '';
      return send(res, message.includes('not pending') ? 409 : 500, {
        error: message.includes('not pending') ? 'order_not_pending' : 'internal_error',
      });
    }
    if (!data) return send(res, 404, { error: 'not_found' });
    return send(res, 200, { result: data });
  };

  const action = (rpcName: string, argsFor: (key: string, body: Record<string, unknown>) => Record<string, unknown>) =>
    async (req: ApiRequest, res: ApiResponse) => {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return send(res, 405, { error: 'method_not_allowed' });
      }
      if (!authorizeAdminRequest(req, res, env)) return;
      const key = getRouteKey(req);
      const body = isRecord(req.body) ? req.body : {};
      if (!key) return send(res, 400, { error: 'invalid_request' });
      if (rpcName === 'admin_extend_license' &&
          (!Number.isSafeInteger(body.hours) || Number(body.hours) < 1 || Number(body.hours) > 876000 ||
           (body.base !== 'now' && body.base !== 'expiry'))) {
        return send(res, 400, { error: 'invalid_request' });
      }

      const { data, error } = await client.rpc(rpcName, argsFor(key, body));
      if (error) return send(res, 500, { error: 'internal_error' });
      if (!data) return send(res, 404, { error: 'not_found' });
      return send(res, 200, { license: data });
    };

  return {
    list,
    listHwidBindings,
    create,
    update,
    audit,
    listOrders,
    reviewOrder,
    revoke: action('admin_revoke_license', (key) => ({ p_key: key })),
    extend: action('admin_extend_license', (key, body) => ({
      p_key: key,
      p_hours: body.hours,
      p_base: body.base,
    })),
    lifetime: action('admin_set_license_lifetime', (key) => ({ p_key: key })),
    resetHwid: action('admin_reset_license_hwid', (key) => ({ p_key: key })),
  };
}