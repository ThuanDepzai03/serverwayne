import { createHash, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readClientProtocol, type ApiRequest, type ApiResponse } from './license.js';
import { encryptHwid, hashHwid, isValidHwid, maskLicenseKey, normalizeHwid } from './hwid.js';

type CustomerUser = { id: string; email?: string | null; email_confirmed_at?: string | null };
type LicenseLookup = {
  eq: (column: string, value: unknown) => LicenseLookup;
  maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
};
export type CustomerClient = {
  auth: {
    getUser: (token: string) => Promise<{
      data: { user: CustomerUser | null };
      error: unknown;
    }>;
  };
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => LicenseLookup;
    };
  };
};
type RateLimiter = { limit: (identifier: string) => Promise<{ success: boolean }> };
type CustomerHandlerOptions = {
  client: CustomerClient;
  env: NodeJS.ProcessEnv;
  rateLimiter?: RateLimiter;
  desktopCodeRateLimiter?: RateLimiter;
  desktopExchangeRateLimiter?: RateLimiter;
  desktopValidateRateLimiter?: RateLimiter;
};

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(body);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isClientUpdateRequired(value: unknown): boolean {
  return record(value) && value.error === 'client_update_required';
}

function validLicenseId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function maskLicense(value: unknown): Record<string, unknown> | null {
  if (!record(value) || typeof value.key !== 'string') return null;
  const safeLicense: Record<string, unknown> = {
    license_id: typeof value.id === 'string' ? value.id : value.license_id,
    key: maskLicenseKey(value.key),
    key_masked: maskLicenseKey(value.key),
  };
  for (const field of [
    'plan',
    'edition',
    'duration_hours',
    'expires_at',
    'activated_at',
    'revoked',
    'created_at',
    'share_bonus_hours',
    'hwid_count',
    'max_hwid_count',
    'status',
    'remaining_seconds',
    'share_link',
  ]) {
    if (field in value) safeLicense[field] = value[field];
  }
  return {
    ...safeLicense,
  };
}

function maskDashboard(value: Record<string, unknown>): Record<string, unknown> {
  const licenses = Array.isArray(value.licenses)
    ? value.licenses.map((license) => maskLicense(license)).filter((license) => license !== null)
    : [];
  const orders = Array.isArray(value.orders)
    ? value.orders.map((order) => {
      if (!record(order)) return null;
      const safeOrder: Record<string, unknown> = {};
      for (const field of ['id', 'plan_code', 'price_vnd', 'transfer_reference', 'status', 'created_at', 'reviewed_at']) {
        if (field in order) safeOrder[field] = order[field];
      }
      safeOrder.license_key = typeof order.license_key === 'string'
        ? maskLicenseKey(order.license_key)
        : null;
      return safeOrder;
      })
      .filter((order) => order !== null)
    : [];
  return { licenses, orders };
}

function signAccountLicense(
  license: Record<string, unknown>,
  hwid: string,
  privateKeyPem: string,
): Record<string, unknown> | null {
  if (typeof license.id !== 'string' || typeof license.key !== 'string' ||
      typeof license.plan !== 'string' ||
      !(typeof license.expires_at === 'string' || license.expires_at === null)) {
    return null;
  }
  const signedPayload = JSON.stringify([
    license.id,
    hwid,
    license.plan,
    license.expires_at,
  ]);
  const signature = sign(
    null,
    Buffer.from(signedPayload, 'utf8'),
    createPrivateKey(privateKeyPem.replace(/\\n/g, '\n')),
  ).toString('base64');
  const remainingSeconds = typeof license.expires_at === 'string'
    ? Math.max(0, Math.floor((Date.parse(license.expires_at) - Date.now()) / 1000))
    : null;
  return {
    valid: true,
    license_id: license.id,
    key: maskLicenseKey(license.key),
    key_masked: maskLicenseKey(license.key),
    hwid,
    plan: license.plan,
    status: license.plan === 'trial' ? 'trial' : 'active',
    expires_at: license.expires_at,
    remaining_seconds: remainingSeconds,
    lifetime: license.plan === 'lifetime',
    signed_payload: signedPayload,
    signature,
  };
}

function requestIdentifier(req: ApiRequest): string {
  const forwardedFor = req.headers['x-forwarded-for'];
  return typeof forwardedFor === 'string' ? forwardedFor.split(',')[0].trim() : 'unknown';
}

export function logCustomerApiFailure(req: ApiRequest, route: string, stage: string, error: unknown) {
  const requestId = req.headers['x-vercel-id'];
  const normalizedRequestId = Array.isArray(requestId) ? requestId[0] : requestId;
  const detail = record(error) ? error : null;
  console.error(JSON.stringify({
    event: 'customer_api_failure',
    route,
    stage,
    request_id: typeof normalizedRequestId === 'string' ? normalizedRequestId : undefined,
    error: {
      name: detail && typeof detail.name === 'string' ? detail.name : error instanceof Error ? error.name : undefined,
      code: detail && typeof detail.code === 'string' ? detail.code : undefined,
    },
  }));
}

async function authenticatedUser(req: ApiRequest, client: CustomerClient): Promise<CustomerUser | null> {
  const authorization = req.headers.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return null;
  const token = authorization.slice(7);
  if (!token || token.length > 4096) return null;
  const { data, error } = await client.auth.getUser(token);
  return error || !data.user?.email_confirmed_at ? null : data.user;
}

function isRateLimited(req: ApiRequest, limiter?: RateLimiter) {
  return limiter ? limiter.limit(requestIdentifier(req)) : Promise.resolve({ success: true });
}

async function captureHwidValue(
  client: CustomerClient,
  req: ApiRequest,
  route: string,
  licenseId: string,
  hwid: string,
  secret: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('admin_capture_hwid_value', {
    p_license_id: licenseId,
    p_hwid_hash: hashHwid(hwid, secret),
    p_hwid_encrypted: encryptHwid(hwid, secret),
  });
  if (error) {
    logCustomerApiFailure(req, route, 'admin_capture_hwid_value RPC', error);
    return false;
  }
  if (!record(data) || data.ok !== true) {
    logCustomerApiFailure(req, route, 'admin_capture_hwid_value RPC', new Error('HWID binding was not found'));
    return false;
  }
  return true;
}

function mappedShareError(error: unknown): { status: number; code: string } {
  const message = record(error) && typeof error.message === 'string' ? error.message : '';
  if (message.includes('share_claims_link_')) return { status: 409, code: 'already_claimed' };
  if (message.includes('owner cannot claim')) return { status: 409, code: 'owner_cannot_claim' };
  if (message.includes('claim limit reached')) return { status: 409, code: 'claim_limit_reached' };
  if (message.includes('bonus limit reached')) return { status: 409, code: 'bonus_limit_reached' };
  if (message.includes('share link unavailable')) return { status: 410, code: 'share_unavailable' };
  if (message.includes('license cannot create share link')) return { status: 409, code: 'license_ineligible' };
  if (message.includes('license cannot claim')) return { status: 409, code: 'license_ineligible' };
  return { status: 500, code: 'internal_error' };
}

export function createCustomerHandlers({
  client,
  env,
  rateLimiter,
  desktopCodeRateLimiter,
  desktopExchangeRateLimiter,
  desktopValidateRateLimiter,
}: CustomerHandlerOptions) {
  const dashboard = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });

    const { data, error } = await client.rpc('customer_dashboard', { p_user_id: user.id });
    if (error) {
      logCustomerApiFailure(req, '/api/user/dashboard', 'customer_dashboard RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!record(data)) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, {
      ...maskDashboard(data),
      email: user.email ?? null,
      download_url: env.WAYNE_DOWNLOAD_URL || '/downloads/wayne.exe',
    });
  };

  const createOrder = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) ||
        ![
          'day', 'month', 'three_months', 'lifetime',
          'internal_day', 'internal_month', 'internal_three_months', 'internal_lifetime',
          'universal_hour',
        ].includes(String(req.body.plan_code))) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }

    const transferReference = `WAYNE-${randomBytes(6).toString('hex').toUpperCase()}`;
    const { data, error } = await client.rpc('customer_create_purchase_order', {
      p_user_id: user.id,
      p_plan_code: req.body.plan_code,
      p_transfer_reference: transferReference,
    });
    if (error) {
      logCustomerApiFailure(req, '/api/user/orders', 'customer_create_purchase_order RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!record(data)) return send(res, 500, { error: 'internal_error' });
    const paymentConfigured = Boolean(
      env.PAYMENT_BANK_NAME && env.PAYMENT_ACCOUNT_NAME && env.PAYMENT_ACCOUNT_NUMBER,
    );
    return send(res, 201, {
      order: data,
      payment: paymentConfigured ? {
        bank_name: env.PAYMENT_BANK_NAME,
        account_name: env.PAYMENT_ACCOUNT_NAME,
        account_number: env.PAYMENT_ACCOUNT_NUMBER,
        transfer_note: transferReference,
      } : null,
    });
  };

  const linkLicense = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }
    if (!record(req.body) || typeof req.body.key !== 'string' ||
        req.body.key.length < 24 || req.body.key.length > 128) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const { data, error } = await client.rpc('customer_link_license', {
      p_user_id: user.id,
      p_key: req.body.key,
    });
    if (error) {
      const message = record(error) && typeof error.message === 'string' ? error.message : '';
      if (message.includes('license already linked')) return send(res, 409, { error: 'license_already_linked' });
      logCustomerApiFailure(req, '/api/user/licenses/link', 'customer_link_license RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!record(data)) return send(res, 404, { error: 'not_found' });
    const license = maskLicense(data);
    if (!license) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, { license });
  };

  const createShareLink = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) || !validLicenseId(req.body.license_id)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }

    const code = randomBytes(32).toString('base64url');
    const { data, error } = await client.rpc('customer_create_share_link', {
      p_user_id: user.id,
      p_license_id: req.body.license_id,
      p_code: code,
    });
    if (error) {
      const mapped = mappedShareError(error);
      if (mapped.status === 500) logCustomerApiFailure(req, '/api/share/create', 'customer_create_share_link RPC', error);
      return send(res, mapped.status, { error: mapped.code });
    }
    if (!record(data) || typeof data.code !== 'string') {
      return send(res, 500, { error: 'internal_error' });
    }
    return send(res, 200, {
      ok: true,
      code: data.code,
      url: `/share/${encodeURIComponent(data.code)}`,
      reward_days: data.reward_days,
      expires_at: data.expires_at,
      claim_count: data.claim_count,
      max_claims: data.max_claims,
    });
  };

  const claimShareReward = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) || typeof req.body.code !== 'string' ||
        req.body.code.length < 20 || req.body.code.length > 128 ||
        !validLicenseId(req.body.license_id)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }
    const { data, error } = await client.rpc('customer_claim_share_reward', {
      p_code: req.body.code,
      p_user_id: user.id,
      p_license_id: req.body.license_id,
    });
    if (error) {
      const mapped = mappedShareError(error);
      if (mapped.status === 500) logCustomerApiFailure(req, '/api/share/reward', 'customer_claim_share_reward RPC', error);
      return send(res, mapped.status, { error: mapped.code });
    }
    if (!record(data)) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, {
      ok: true,
      reward_days: 3,
      license_id: data.license_id,
      key_masked: data.key_masked,
      expires_at: data.expires_at,
      remaining_seconds: data.remaining_seconds,
      share_bonus_hours: data.share_bonus_hours,
      claim_count: data.claim_count,
    });
  };

  const accountLicense = (rpcName: 'activate_account_license' | 'validate_account_license') =>
    async (req: ApiRequest, res: ApiResponse) => {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return send(res, 405, { error: 'method_not_allowed' });
      }
      const user = await authenticatedUser(req, client);
      if (!user) return send(res, 401, { error: 'unauthorized' });
      if (rpcName === 'activate_account_license' &&
          !(await isRateLimited(req, rateLimiter)).success) {
        return send(res, 429, { valid: false, error: 'rate_limited' });
      }
      if (!record(req.body) || !validLicenseId(req.body.license_id) ||
          typeof req.body.hwid !== 'string' || !isValidHwid(req.body.hwid)) {
        return send(res, 400, { valid: false, error: 'invalid_request' });
      }
      if (!env.HWID_HASH_SECRET || !env.LICENSE_SIGNING_PRIVATE_KEY) {
        logCustomerApiFailure(req, `/api/user/licenses/${rpcName === 'activate_account_license' ? 'activate' : 'validate'}`,
          'configuration', new Error('Account license configuration is missing'));
        return send(res, 500, { valid: false, error: 'internal_error' });
      }

      const hwid = normalizeHwid(req.body.hwid);
      const { data, error } = await client.rpc(rpcName, {
        p_user_id: user.id,
        p_license_id: req.body.license_id,
        p_hwid_hash: hashHwid(hwid, env.HWID_HASH_SECRET),
        p_client_protocol: readClientProtocol(req),
      });
      if (error) {
        logCustomerApiFailure(
          req,
          `/api/user/licenses/${rpcName === 'activate_account_license' ? 'activate' : 'validate'}`,
          `${rpcName} RPC`,
          error,
        );
        return send(res, 500, { valid: false, error: 'internal_error' });
      }
      if (isClientUpdateRequired(data)) {
        return send(res, 426, { valid: false, error: 'client_update_required' });
      }
      if (!record(data) || data.valid !== true || !record(data.license)) {
        return send(res, 200, { valid: false });
      }
      if (typeof data.license.id === 'string') {
        await captureHwidValue(
          client,
          req,
          `/api/user/licenses/${rpcName === 'activate_account_license' ? 'activate' : 'validate'}`,
          data.license.id,
          hwid,
          env.HWID_HASH_SECRET,
        );
      }

      const signed = signAccountLicense(data.license, hwid, env.LICENSE_SIGNING_PRIVATE_KEY);
      return signed
        ? send(res, 200, signed)
        : send(res, 500, { valid: false, error: 'internal_error' });
    };

  const createDesktopActivationCode = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) || !validLicenseId(req.body.license_id)) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!desktopCodeRateLimiter) return send(res, 503, { error: 'rate_limit_unavailable' });
    const [ipLimit, userLimit] = await Promise.all([
      desktopCodeRateLimiter.limit(`ip:${requestIdentifier(req)}`),
      desktopCodeRateLimiter.limit(`user:${user.id}`),
    ]);
    if (!ipLimit.success || !userLimit.success) return send(res, 429, { error: 'rate_limited' });

    const code = randomBytes(32).toString('base64url');
    const codeHash = createHash('sha256').update(code, 'utf8').digest('hex');
    const { data, error } = await client.rpc('customer_create_desktop_activation_code', {
      p_user_id: user.id,
      p_license_id: req.body.license_id,
      p_code_hash: codeHash,
    });
    if (error) {
      logCustomerApiFailure(req, '/api/user/licenses/desktop-code', 'customer_create_desktop_activation_code RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!record(data) || data.ok !== true) {
      return data && record(data) && data.reason === 'license_inactive'
        ? send(res, 409, { error: 'license_inactive' })
        : send(res, 404, { error: 'license_unavailable' });
    }
    return send(res, 200, {
      ok: true,
      code,
      expires_at: typeof data.expires_at === 'string' ? data.expires_at : undefined,
    });
  };

  const exchangeDesktopActivationCode = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!record(req.body) ||
        typeof req.body.code !== 'string' ||
        !/^[A-Za-z0-9_-]{20,128}$/.test(req.body.code) ||
        typeof req.body.hwid !== 'string' ||
        !isValidHwid(req.body.hwid)) {
      return send(res, 400, { valid: false, error: 'invalid_request' });
    }
    if (!desktopExchangeRateLimiter) {
      return send(res, 503, { valid: false, error: 'rate_limit_unavailable' });
    }
    if (!(await isRateLimited(req, desktopExchangeRateLimiter)).success) {
      return send(res, 429, { valid: false, error: 'rate_limited' });
    }
    if (!env.HWID_HASH_SECRET || !env.LICENSE_SIGNING_PRIVATE_KEY) {
      logCustomerApiFailure(
        req,
        '/api/user/licenses/desktop-exchange',
        'configuration',
        new Error('Desktop exchange configuration is missing'),
      );
      return send(res, 500, { valid: false, error: 'internal_error' });
    }

    const codeHash = createHash('sha256').update(req.body.code, 'utf8').digest('hex');
    const hwid = normalizeHwid(req.body.hwid);
    const { data, error } = await client.rpc('exchange_desktop_activation_code', {
      p_code_hash: codeHash,
      p_hwid_hash: hashHwid(hwid, env.HWID_HASH_SECRET),
      p_client_protocol: readClientProtocol(req),
    });
    if (error) {
      logCustomerApiFailure(req, '/api/user/licenses/desktop-exchange', 'exchange_desktop_activation_code RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (!record(data) || data.valid !== true || !record(data.license)) {
      const reason = record(data) && typeof data.reason === 'string' ? data.reason : '';
      if (reason === 'client_update_required') {
        return send(res, 426, { valid: false, error: 'client_update_required' });
      }
      if (reason === 'device_limit') return send(res, 409, { valid: false, error: 'device_limit' });
      if (reason === 'license_inactive') return send(res, 409, { valid: false, error: 'license_inactive' });
      return send(res, 410, { valid: false, error: 'activation_code_unavailable' });
    }
    if (typeof data.license.id === 'string') {
      await captureHwidValue(
        client,
        req,
        '/api/user/licenses/desktop-exchange',
        data.license.id,
        hwid,
        env.HWID_HASH_SECRET,
      );
    }

    const signed = signAccountLicense(data.license, hwid, env.LICENSE_SIGNING_PRIVATE_KEY);
    return signed
      ? send(res, 200, signed)
      : send(res, 500, { valid: false, error: 'internal_error' });
  };

  const validateDesktopLicense = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { valid: false, error: 'method_not_allowed' });
    }
    if (!record(req.body) ||
        !validLicenseId(req.body.license_id) ||
        typeof req.body.hwid !== 'string' ||
        !isValidHwid(req.body.hwid)) {
      return send(res, 400, { valid: false, error: 'invalid_request' });
    }
    if (!desktopValidateRateLimiter) {
      return send(res, 503, { valid: false, error: 'rate_limit_unavailable' });
    }
    if (!(await isRateLimited(req, desktopValidateRateLimiter)).success) {
      return send(res, 429, { valid: false, error: 'rate_limited' });
    }
    if (!env.HWID_HASH_SECRET || !env.LICENSE_SIGNING_PRIVATE_KEY) {
      logCustomerApiFailure(
        req,
        '/api/user/licenses/desktop-validate',
        'configuration',
        new Error('Desktop validation configuration is missing'),
      );
      return send(res, 500, { valid: false, error: 'internal_error' });
    }

    const hwid = normalizeHwid(req.body.hwid);
    const { data, error } = await client.rpc('validate_desktop_license', {
      p_license_id: req.body.license_id,
      p_hwid_hash: hashHwid(hwid, env.HWID_HASH_SECRET),
      p_client_protocol: readClientProtocol(req),
    });
    if (error) {
      logCustomerApiFailure(req, '/api/user/licenses/desktop-validate', 'validate_desktop_license RPC', error);
      return send(res, 500, { valid: false, error: 'internal_error' });
    }
    if (isClientUpdateRequired(data)) {
      return send(res, 426, { valid: false, error: 'client_update_required' });
    }
    if (!record(data) || data.valid !== true || !record(data.license)) {
      return send(res, 200, { valid: false });
    }
    if (typeof data.license.id === 'string') {
      await captureHwidValue(
        client,
        req,
        '/api/user/licenses/desktop-validate',
        data.license.id,
        hwid,
        env.HWID_HASH_SECRET,
      );
    }

    const signed = signAccountLicense(data.license, hwid, env.LICENSE_SIGNING_PRIVATE_KEY);
    return signed
      ? send(res, 200, signed)
      : send(res, 500, { valid: false, error: 'internal_error' });
  };

  const getShareLink = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const rawCode = req.query?.code;
    const code = typeof rawCode === 'string' ? rawCode : null;
    if (!code || code.length < 20 || code.length > 128) {
      return send(res, 400, { error: 'invalid_request' });
    }
    const { data, error } = await client.rpc('get_share_link', { p_code: code });
    if (error) {
      logCustomerApiFailure(req, '/api/share/:code', 'get_share_link RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!record(data) || data.active !== true) return send(res, 404, { error: 'not_found' });
    return send(res, 200, data);
  };

  return {
    dashboard,
    createOrder,
    linkLicense,
    createShareLink,
    claimShareReward,
    createDesktopActivationCode,
    exchangeDesktopActivationCode,
    validateDesktopLicense,
    getShareLink,
    activateAccountLicense: accountLicense('activate_account_license'),
    validateAccountLicense: accountLicense('validate_account_license'),
  };
}
