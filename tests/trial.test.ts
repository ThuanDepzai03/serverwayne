import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../server/api/_lib/license.js';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  limit: vi.fn(),
}));

vi.mock('../server/api/_lib/runtime.js', () => ({
  getLicenseClient: () => ({ rpc: mocks.rpc }),
  getTrialRateLimiter: () => ({ limit: mocks.limit }),
}));

vi.mock('../server/api/_lib/customer.js', () => ({
  logCustomerApiFailure: vi.fn(),
}));

import handler from '../server/api/trial.js';

function responseHarness() {
  const result: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = { headers: {} };
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; return this; },
    setHeader(name: string, value: string) { result.headers[name] = value; return this; },
  } as unknown as ApiResponse;
  return { response, result };
}

function request(body: unknown) {
  return {
    method: 'POST',
    body,
    headers: { 'x-forwarded-for': '203.0.113.10' },
  } as ApiRequest;
}

describe('automatic trial API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('HWID_HASH_SECRET', 'test-secret');
    mocks.limit.mockResolvedValue({ success: true });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('returns the saved key for an existing HWID instead of issuing the generated key', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        key: 'previously-issued-license-key',
        plan: 'trial',
        revoked: false,
        expires_at: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        share_bonus_hours: 0,
      },
      error: null,
    });
    const { response, result } = responseHarness();

    await handler(request({ hwid: '  known-device-hwid  ', key: '' }), response);

    expect(mocks.rpc).toHaveBeenCalledWith('create_or_get_trial', {
      p_key: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
      p_hwid_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_legacy_hwid_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      active: true,
      status: 'trial',
      key: 'previously-issued-license-key',
      share_bonus_seconds: 0,
    });
  });

  it('returns an existing expired trial as expired without creating a replacement', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        key: 'expired-license-key',
        plan: 'trial',
        revoked: false,
        expires_at: '2020-01-01T00:00:00.000Z',
        share_bonus_hours: 0,
      },
      error: null,
    });
    const { response, result } = responseHarness();

    await handler(request({ hwid: 'known-device-hwid', key: '' }), response);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: false,
      active: false,
      expired: true,
      status: 'expired',
      key: 'expired-license-key',
    });
  });

  it('blocks malformed HWIDs before accessing the trial registry', async () => {
    const { response, result } = responseHarness();

    await handler(request({ hwid: 'short', key: '' }), response);

    expect(result.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
