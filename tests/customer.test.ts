import { createHash, createHmac, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCustomerHandlers, type CustomerClient } from '../server/api/_lib/customer.js';
import { decryptHwid } from '../server/api/_lib/hwid.js';
import { createAdminLicenseHandlers, type ApiRequest, type ApiResponse } from '../server/api/_lib/license.js';
import type { LicenseClient } from '../server/api/_lib/license.js';

function responseHarness() {
  const result: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = { headers: {} };
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; return this; },
    setHeader(name: string, value: string) { result.headers[name] = value; return this; },
  } as unknown as ApiResponse;
  return { response, result };
}

function request(method: string, body?: unknown, authorization?: string, query?: ApiRequest['query']) {
  return {
    method,
    body,
    headers: authorization ? { authorization } : {},
    query,
  } as ApiRequest;
}

function customerClient(options: {
  user?: { id: string; email: string; email_confirmed_at: string | null } | null;
  rpcData?: unknown;
  rpcError?: unknown;
  license?: Record<string, unknown> | null;
}) {
  const rpc = vi.fn().mockImplementation(async (name: string) => (
    name === 'admin_capture_hwid_value'
      ? { data: { ok: true }, error: null }
      : { data: options.rpcData ?? {}, error: options.rpcError ?? null }
  ));
  const maybeSingle = vi.fn().mockResolvedValue({ data: options.license ?? null, error: null });
  const eq = vi.fn().mockReturnThis();
  const select = vi.fn().mockReturnValue({ eq });
  eq.mockReturnValue({ eq, maybeSingle });
  const from = vi.fn().mockReturnValue({ select });
  const getUser = vi.fn().mockResolvedValue({
    data: { user: options.user ?? null },
    error: options.user ? null : { message: 'invalid token' },
  });
  return {
    client: { auth: { getUser }, rpc, from } as unknown as CustomerClient,
    rpc,
    from,
    getUser,
  };
}

const verifiedUser = {
  id: 'user-123',
  email: 'user@example.com',
  email_confirmed_at: '2026-12-05T00:00:00.000Z',
};
const paymentEnv = {
  PAYMENT_BANK_NAME: 'Example Bank',
  PAYMENT_ACCOUNT_NAME: 'Wayne',
  PAYMENT_ACCOUNT_NUMBER: '1234567890',
};
const signingKeys = generateKeyPairSync('ed25519');
const signingPrivateKey = signingKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const licenseId = '123e4567-e89b-42d3-a456-426614174000';

describe('customer portal API handlers', () => {
  it('requires an authenticated, verified account for dashboard data', async () => {
    const unauthenticated = customerClient({});
    const handlers = createCustomerHandlers({ client: unauthenticated.client, env: {} });
    const denied = responseHarness();
    await handlers.dashboard(request('GET'), denied.response);
    expect(denied.result.status).toBe(401);
    expect(unauthenticated.rpc).not.toHaveBeenCalled();

    const unverified = customerClient({ user: { ...verifiedUser, email_confirmed_at: null } });
    const unverifiedHandlers = createCustomerHandlers({ client: unverified.client, env: {} });
    const unverifiedResponse = responseHarness();
    await unverifiedHandlers.dashboard(request('GET', undefined, 'Bearer access-token'), unverifiedResponse.response);
    expect(unverifiedResponse.result.status).toBe(401);
    expect(unverified.rpc).not.toHaveBeenCalled();
  });

  it('masks license keys returned by the customer dashboard', async () => {
    const fake = customerClient({
      user: verifiedUser,
      rpcData: {
        licenses: [{ id: licenseId, key: 'secret-license-key-1234', plan: 'trial', edition: 'both' }],
        orders: [{ id: 'order-1', license_key: 'secret-order-key-5678' }],
      },
    });
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: { WAYNE_DOWNLOAD_URL: 'https://downloads.example.com/wayne.exe' },
    });
    const { response, result } = responseHarness();

    await handlers.dashboard(request('GET', undefined, 'Bearer access-token'), response);

    expect(result.body?.licenses).toEqual([
      expect.objectContaining({ license_id: licenseId, key: '****1234', key_masked: '****1234', edition: 'both' }),
    ]);
    expect(result.body?.orders).toEqual([
      expect.objectContaining({ license_key: '****5678' }),
    ]);
    expect(result.body?.download_url).toBe('https://downloads.example.com/wayne.exe');
    expect(JSON.stringify(result.body)).not.toContain('secret-license-key-1234');
    expect(JSON.stringify(result.body)).not.toContain('secret-order-key-5678');
  });

  it('masks the linked key and strips any legacy raw HWID', async () => {
    const fake = customerClient({
      user: verifiedUser,
      rpcData: {
        id: licenseId,
        key: 'secret-license-key-12345',
        hwid: 'legacy-raw-device-hwid',
        plan: 'trial',
      },
    });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.linkLicense(request('POST', { key: 'secret-license-key-12345' }, 'Bearer access-token'), response);

    expect(result.body?.license).toMatchObject({
      license_id: licenseId,
      key: '****2345',
      key_masked: '****2345',
    });
    expect(JSON.stringify(result.body)).not.toContain('secret-license-key-12345');
    expect(JSON.stringify(result.body)).not.toContain('legacy-raw-device-hwid');
  });

  it('activates account-owned licenses using a server HMAC and returns a masked signed response', async () => {
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const fake = customerClient({
      user: verifiedUser,
      rpcData: {
        valid: true,
        license: { id: licenseId, key: 'secret-license-key-1234', plan: 'trial', expires_at: expiresAt },
      },
    });
    const secret = 'private-hwid-hash-secret';
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: { HWID_HASH_SECRET: secret, LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
    });
    const { response, result } = responseHarness();

    await handlers.activateAccountLicense(request('POST', {
      license_id: licenseId,
      hwid: '  device-hwid  ',
      client_protocol: 2,
    }, 'Bearer access-token'), response);

    expect(fake.rpc).toHaveBeenCalledWith('activate_account_license', {
      p_user_id: verifiedUser.id,
      p_license_id: licenseId,
      p_hwid_hash: createHmac('sha256', secret).update('device-hwid').digest('hex'),
      p_client_protocol: 2,
    });
    const captureArgs = fake.rpc.mock.calls.find(([name]) => name === 'admin_capture_hwid_value')?.[1];
    expect(typeof captureArgs?.p_hwid_encrypted).toBe('string');
    expect(decryptHwid(String(captureArgs?.p_hwid_encrypted), secret)).toBe('device-hwid');
    expect(result.body).toMatchObject({
      valid: true,
      license_id: licenseId,
      key: '****1234',
      key_masked: '****1234',
      hwid: 'device-hwid',
    });
    const payload = JSON.stringify([licenseId, 'device-hwid', 'trial', expiresAt]);
    expect(result.body?.signed_payload).toBe(payload);
    expect(verify(
      null,
      Buffer.from(payload, 'utf8'),
      signingKeys.publicKey,
      Buffer.from(String(result.body?.signature), 'base64'),
    )).toBe(true);
  });

  it('creates a short-lived desktop code only for an authenticated account license', async () => {
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const fake = customerClient({ user: verifiedUser, rpcData: { ok: true, expires_at: expiresAt } });
    const limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: {},
      desktopCodeRateLimiter: limiter,
    });
    const { response, result } = responseHarness();

    await handlers.createDesktopActivationCode(request('POST', { license_id: licenseId }, 'Bearer access-token'), response);

    const code = String(result.body?.code);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, expires_at: expiresAt });
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fake.rpc).toHaveBeenCalledWith('customer_create_desktop_activation_code', {
      p_user_id: verifiedUser.id,
      p_license_id: licenseId,
      p_code_hash: createHash('sha256').update(code).digest('hex'),
    });
    expect(limiter.limit).toHaveBeenCalledTimes(2);
  });

  it('does not create desktop codes for inactive licenses', async () => {
    const fake = customerClient({ user: verifiedUser, rpcData: { ok: false, reason: 'license_inactive' } });
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: {},
      desktopCodeRateLimiter: { limit: vi.fn().mockResolvedValue({ success: true }) },
    });
    const { response, result } = responseHarness();

    await handlers.createDesktopActivationCode(request('POST', { license_id: licenseId }, 'Bearer access-token'), response);

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: 'license_inactive' });
  });

  it('exchanges a one-time desktop code without Supabase login and signs the account license', async () => {
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const code = 'x'.repeat(43);
    const secret = 'private-hwid-hash-secret';
    const fake = customerClient({
      rpcData: {
        valid: true,
        license: { id: licenseId, key: 'secret-license-key-1234', plan: 'month', expires_at: expiresAt },
      },
    });
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: { HWID_HASH_SECRET: secret, LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
      desktopExchangeRateLimiter: { limit: vi.fn().mockResolvedValue({ success: true }) },
    });
    const { response, result } = responseHarness();

    await handlers.exchangeDesktopActivationCode(request('POST', {
      code,
      hwid: '  device-hwid  ',
      client_protocol: 2,
    }), response);

    expect(fake.getUser).not.toHaveBeenCalled();
    expect(fake.rpc).toHaveBeenCalledWith('exchange_desktop_activation_code', {
      p_code_hash: createHash('sha256').update(code).digest('hex'),
      p_hwid_hash: createHmac('sha256', secret).update('device-hwid').digest('hex'),
      p_client_protocol: 2,
    });
    const captureArgs = fake.rpc.mock.calls.find(([name]) => name === 'admin_capture_hwid_value')?.[1];
    expect(decryptHwid(String(captureArgs?.p_hwid_encrypted), secret)).toBe('device-hwid');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      valid: true,
      license_id: licenseId,
      key: '****1234',
      key_masked: '****1234',
      hwid: 'device-hwid',
    });
    const payload = JSON.stringify([licenseId, 'device-hwid', 'month', expiresAt]);
    expect(result.body?.signed_payload).toBe(payload);
    expect(verify(
      null,
      Buffer.from(payload, 'utf8'),
      signingKeys.publicKey,
      Buffer.from(String(result.body?.signature), 'base64'),
    )).toBe(true);
  });

  it('validates a saved desktop license and signs the current HWID without account login', async () => {
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    const secret = 'private-hwid-hash-secret';
    const fake = customerClient({
      rpcData: {
        valid: true,
        license: { id: licenseId, key: 'secret-license-key-1234', plan: 'month', expires_at: expiresAt },
      },
    });
    const limiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: { HWID_HASH_SECRET: secret, LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
      desktopValidateRateLimiter: limiter,
    });
    const { response, result } = responseHarness();

    await handlers.validateDesktopLicense(request('POST', {
      license_id: licenseId,
      hwid: '  device-hwid  ',
      client_protocol: 2,
    }), response);

    expect(fake.getUser).not.toHaveBeenCalled();
    expect(fake.rpc).toHaveBeenCalledWith('validate_desktop_license', {
      p_license_id: licenseId,
      p_hwid_hash: createHmac('sha256', secret).update('device-hwid').digest('hex'),
      p_client_protocol: 2,
    });
    const captureArgs = fake.rpc.mock.calls.find(([name]) => name === 'admin_capture_hwid_value')?.[1];
    expect(decryptHwid(String(captureArgs?.p_hwid_encrypted), secret)).toBe('device-hwid');
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      valid: true,
      license_id: licenseId,
      key: '****1234',
      hwid: 'device-hwid',
    });
    const payload = JSON.stringify([licenseId, 'device-hwid', 'month', expiresAt]);
    expect(result.body?.signed_payload).toBe(payload);
    expect(verify(
      null,
      Buffer.from(payload, 'utf8'),
      signingKeys.publicKey,
      Buffer.from(String(result.body?.signature), 'base64'),
    )).toBe(true);
    expect(limiter.limit).toHaveBeenCalledTimes(1);
  });

  it('fails closed when desktop license validation is not rate limited', async () => {
    const fake = customerClient({});
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.validateDesktopLicense(request('POST', {
      license_id: licenseId,
      hwid: 'device-hwid',
    }), response);

    expect(result.status).toBe(503);
    expect(result.body).toEqual({ valid: false, error: 'rate_limit_unavailable' });
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('rejects expired or already-used desktop codes and enforces device limits', async () => {
    const rateLimiter = { limit: vi.fn().mockResolvedValue({ success: true }) };
    const handler = createCustomerHandlers({
      client: customerClient({ rpcData: { valid: false, reason: 'activation_code_unavailable' } }).client,
      env: { HWID_HASH_SECRET: 'private-hwid-hash-secret', LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
      desktopExchangeRateLimiter: rateLimiter,
    });
    const unavailable = responseHarness();
    await handler.exchangeDesktopActivationCode(request('POST', {
      code: 'x'.repeat(43),
      hwid: 'device-hwid',
    }), unavailable.response);
    expect(unavailable.result.status).toBe(410);
    expect(unavailable.result.body).toEqual({ valid: false, error: 'activation_code_unavailable' });

    const limitedHandler = createCustomerHandlers({
      client: customerClient({ rpcData: { valid: false, reason: 'device_limit' } }).client,
      env: { HWID_HASH_SECRET: 'private-hwid-hash-secret', LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
      desktopExchangeRateLimiter: rateLimiter,
    });
    const limited = responseHarness();
    await limitedHandler.exchangeDesktopActivationCode(request('POST', {
      code: 'y'.repeat(43),
      hwid: 'device-hwid',
    }), limited.response);
    expect(limited.result.status).toBe(409);
    expect(limited.result.body).toEqual({ valid: false, error: 'device_limit' });
  });

  it('fails closed when desktop activation rate limiting is not configured', async () => {
    const fake = customerClient({ user: verifiedUser });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.createDesktopActivationCode(request('POST', { license_id: licenseId }, 'Bearer access-token'), response);

    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: 'rate_limit_unavailable' });
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('rejects malformed account activation before calling the database', async () => {
    const fake = customerClient({ user: verifiedUser });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.activateAccountLicense(request('POST', {
      license_id: licenseId,
      hwid: 'short',
    }, 'Bearer access-token'), response);

    expect(result.status).toBe(400);
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('creates a bank-transfer order using the server-side plan and price mapping', async () => {
    const fake = customerClient({ user: verifiedUser, rpcData: { id: 'order-1', plan_code: 'three_months' } });
    const handlers = createCustomerHandlers({ client: fake.client, env: paymentEnv });
    const { response, result } = responseHarness();

    await handlers.createOrder(request('POST', { plan_code: 'three_months', price_vnd: 1 }, 'Bearer access-token'), response);

    expect(fake.rpc).toHaveBeenCalledWith('customer_create_purchase_order', {
      p_user_id: verifiedUser.id,
      p_plan_code: 'three_months',
      p_transfer_reference: expect.stringMatching(/^WAYNE-[A-F0-9]{12}$/),
    });
    expect(result.status).toBe(201);
    expect(result.body?.payment).toMatchObject({
      bank_name: 'Example Bank',
      account_number: '1234567890',
      transfer_note: expect.stringMatching(/^WAYNE-/),
    });
  });

  it.each([
    ['internal_day', 10000],
    ['internal_month', 120000],
    ['internal_three_months', 240000],
    ['internal_lifetime', 500000],
    ['universal_hour', 5000],
  ])('creates a catalog order for %s at the server-assigned price', async (planCode, priceVnd) => {
    const fake = customerClient({
      user: verifiedUser,
      rpcData: { id: 'order-1', plan_code: planCode, price_vnd: priceVnd },
    });
    const handlers = createCustomerHandlers({ client: fake.client, env: paymentEnv });
    const { response, result } = responseHarness();

    await handlers.createOrder(request('POST', { plan_code: planCode, price_vnd: 1 }, 'Bearer ******'), response);

    expect(fake.rpc).toHaveBeenCalledWith('customer_create_purchase_order', {
      p_user_id: verifiedUser.id,
      p_plan_code: planCode,
      p_transfer_reference: expect.stringMatching(/^WAYNE-[A-F0-9]{12}$/),
    });
    expect(result.status).toBe(201);
    expect(result.body?.order).toMatchObject({ plan_code: planCode, price_vnd: priceVnd });
  });
  it('creates a pending order for manual Telegram payment when bank details are not configured', async () => {
    const fake = customerClient({
      user: verifiedUser,
      rpcData: { id: 'order-manual', plan_code: 'day', transfer_reference: 'WAYNE-0123456789AB' },
    });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.createOrder(request('POST', { plan_code: 'day' }, 'Bearer access-token'), response);

    expect(result.status).toBe(201);
    expect(fake.rpc).toHaveBeenCalledWith('customer_create_purchase_order', {
      p_user_id: verifiedUser.id,
      p_plan_code: 'day',
      p_transfer_reference: expect.stringMatching(/^WAYNE-[A-F0-9]{12}$/),
    });
    expect(result.body).toMatchObject({
      order: { id: 'order-manual' },
      payment: null,
    });
  });

  it('claims a share reward by owned license ID and rejects duplicate claims', async () => {
    const fake = customerClient({
      user: verifiedUser,
      rpcError: { message: 'duplicate key violates unique constraint "share_claims_link_claimer_key_unique"' },
    });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.claimShareReward(request('POST', {
      code: 'a'.repeat(32),
      license_id: licenseId,
    }, 'Bearer access-token'), response);

    expect(fake.rpc).toHaveBeenCalledWith('customer_claim_share_reward', {
      p_code: 'a'.repeat(32),
      p_user_id: verifiedUser.id,
      p_license_id: licenseId,
    });
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: 'already_claimed' });
  });

  it('applies the distributed rate limit before creating share links', async () => {
    const fake = customerClient({ user: verifiedUser, rpcData: { code: 'b'.repeat(32) } });
    const limiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
    const handlers = createCustomerHandlers({ client: fake.client, env: {}, rateLimiter: limiter });
    const { response, result } = responseHarness();

    await handlers.createShareLink(request('POST', { license_id: licenseId }, 'Bearer access-token'), response);

    expect(result.status).toBe(429);
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('exposes purchase orders only to an authenticated admin and returns license key on approval', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: [{ id: 'order-1', status: 'pending' }], error: null })
      .mockResolvedValueOnce({
        data: { order: { id: 'order-1', status: 'approved' }, license: { key: 'new-license-key' } },
        error: null,
      });
    const client = { rpc, from: vi.fn() } as unknown as LicenseClient;
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'admin-secret' } });
    const denied = responseHarness();
    await handlers.listOrders(request('GET'), denied.response);
    expect(denied.result.status).toBe(401);

    const headers = 'Bearer admin-secret';
    const list = responseHarness();
    await handlers.listOrders(request('GET', undefined, headers), list.response);
    expect(list.result.body?.orders).toHaveLength(1);

    const review = responseHarness();
    await handlers.reviewOrder(request('POST', { action: 'approve' }, headers, { id: '123e4567-e89b-12d3-a456-426614174000' }), review.response);
    expect(rpc).toHaveBeenLastCalledWith('admin_review_purchase_order', {
      p_order_id: '123e4567-e89b-12d3-a456-426614174000',
      p_approved: true,
      p_key: expect.any(String),
    });
    expect(review.result.body?.result).toMatchObject({ license: { key: 'new-license-key' } });
  });
});
