import { createHmac, randomBytes } from 'node:crypto';
import type { ApiRequest, ApiResponse } from './license.js';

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
};

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json(body);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export function createCustomerHandlers({ client, env, rateLimiter }: CustomerHandlerOptions) {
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
    return send(res, 200, { ...data, email: user.email ?? null });
  };

  const createOrder = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) ||
        !['day', 'month', 'three_months', 'lifetime'].includes(String(req.body.plan_code))) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!env.PAYMENT_BANK_NAME || !env.PAYMENT_ACCOUNT_NAME || !env.PAYMENT_ACCOUNT_NUMBER) {
      return send(res, 503, { error: 'payment_not_configured' });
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
    return send(res, 201, {
      order: data,
      payment: {
        bank_name: env.PAYMENT_BANK_NAME,
        account_name: env.PAYMENT_ACCOUNT_NAME,
        account_number: env.PAYMENT_ACCOUNT_NUMBER,
        transfer_note: transferReference,
      },
    });
  };

  const linkLicense = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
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
    return send(res, 200, { license: data });
  };

  const createShareLink = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    const user = await authenticatedUser(req, client);
    if (!user) return send(res, 401, { error: 'unauthorized' });
    if (!record(req.body) || typeof req.body.license_key !== 'string' ||
        req.body.license_key.length < 1 || req.body.license_key.length > 128) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }

    const code = randomBytes(32).toString('base64url');
    const { data, error } = await client.rpc('customer_create_share_link', {
      p_user_id: user.id,
      p_license_key: req.body.license_key,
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
        typeof req.body.license_key !== 'string' ||
        req.body.license_key.length < 1 || req.body.license_key.length > 128) {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (!(await isRateLimited(req, rateLimiter)).success) {
      return send(res, 429, { error: 'rate_limited' });
    }
    if (!env.HWID_HASH_SECRET) return send(res, 503, { error: 'reward_not_configured' });

    const { data: license, error: licenseError } = await client.from('licenses')
      .select('hwid')
      .eq('key', req.body.license_key)
      .eq('owner_user_id', user.id)
      .maybeSingle();
    if (licenseError) {
      logCustomerApiFailure(req, '/api/share/reward', 'license ownership lookup', licenseError);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!license || typeof license.hwid !== 'string' || license.hwid.length === 0) {
      return send(res, 409, { error: 'license_ineligible' });
    }
    const hwidHash = createHmac('sha256', env.HWID_HASH_SECRET).update(license.hwid).digest('hex');
    const { data, error } = await client.rpc('customer_claim_share_reward', {
      p_code: req.body.code,
      p_user_id: user.id,
      p_license_key: req.body.license_key,
      p_hwid_hash: hwidHash,
    });
    if (error) {
      const mapped = mappedShareError(error);
      if (mapped.status === 500) logCustomerApiFailure(req, '/api/share/reward', 'customer_claim_share_reward RPC', error);
      return send(res, mapped.status, { error: mapped.code });
    }
    if (!record(data)) return send(res, 500, { error: 'internal_error' });
    return send(res, 200, { ok: true, reward_days: 3, ...data });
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

  return { dashboard, createOrder, linkLicense, createShareLink, claimShareReward, getShareLink };
}
