import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCustomerHandlers, type CustomerClient } from '../server/api/_lib/customer.js';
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
  const rpc = vi.fn().mockResolvedValue({ data: options.rpcData ?? {}, error: options.rpcError ?? null });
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

  it('does not create an order before payment destination details are configured', async () => {
    const fake = customerClient({ user: verifiedUser });
    const handlers = createCustomerHandlers({ client: fake.client, env: {} });
    const { response, result } = responseHarness();

    await handlers.createOrder(request('POST', { plan_code: 'day' }, 'Bearer access-token'), response);

    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: 'payment_not_configured' });
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('derives the claim HWID hash from the stored license and rejects duplicate claims', async () => {
    const fake = customerClient({
      user: verifiedUser,
      license: { hwid: 'device-hwid' },
      rpcError: { message: 'duplicate key violates unique constraint "share_claims_link_hwid_unique"' },
    });
    const secret = 'private-hwid-hash-secret';
    const handlers = createCustomerHandlers({
      client: fake.client,
      env: { HWID_HASH_SECRET: secret },
    });
    const { response, result } = responseHarness();

    await handlers.claimShareReward(request('POST', {
      code: 'a'.repeat(32),
      license_key: 'trial-key',
    }, 'Bearer access-token'), response);

    expect(fake.rpc).toHaveBeenCalledWith('customer_claim_share_reward', {
      p_code: 'a'.repeat(32),
      p_user_id: verifiedUser.id,
      p_license_key: 'trial-key',
      p_hwid_hash: createHmac('sha256', secret).update('device-hwid').digest('hex'),
    });
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: 'already_claimed' });
  });

  it('applies the distributed rate limit before creating share links', async () => {
    const fake = customerClient({ user: verifiedUser, rpcData: { code: 'b'.repeat(32) } });
    const limiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
    const handlers = createCustomerHandlers({ client: fake.client, env: {}, rateLimiter: limiter });
    const { response, result } = responseHarness();

    await handlers.createShareLink(request('POST', { license_key: 'trial-key' }, 'Bearer access-token'), response);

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
