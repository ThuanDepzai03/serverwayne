<<<<<<< HEAD
import { generateKeyPairSync, verify } from 'node:crypto';
=======
import { createHmac } from 'node:crypto';
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
import { describe, expect, it, vi } from 'vitest';
import {
  createAdminLicenseHandlers,
  createAdminSessionHandlers,
  createLicenseHandlers,
  type ApiRequest,
  type ApiResponse,
  type LicenseClient,
} from '../api/_lib/license.js';

<<<<<<< HEAD
const signingKeys = generateKeyPairSync('ed25519');
const signingPrivateKey = signingKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
=======
const signingSecret = 'test-signing-secret';
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85

function responseHarness() {
  const result: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = {
    headers: {},
  };
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; return this; },
    setHeader(name: string, value: string) { result.headers[name] = value; return this; },
  } as unknown as ApiResponse;
  return { response, result };
}

function request(method: string, body: unknown, headers: Record<string, string> = {}) {
  return { method, body, headers } as unknown as ApiRequest;
}

function clientWithRpc(data: unknown, error: unknown = null): LicenseClient {
  return {
    rpc: vi.fn().mockResolvedValue({ data, error }),
    from: vi.fn(),
  } as unknown as LicenseClient;
}

const activeTrial = {
  key: 'trial-key',
  hwid: 'device-a',
  plan: 'trial' as const,
  duration_hours: 24,
  expires_at: '2026-12-06T00:00:00.000Z',
  activated_at: '2026-12-05T00:00:00.000Z',
  revoked: false,
  created_at: '2026-12-05T00:00:00.000Z',
};

describe('license API handlers', () => {
  it('activates only through the atomic database RPC and signs license claims', async () => {
    const client = clientWithRpc({ valid: true, license: activeTrial });
<<<<<<< HEAD
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey } });
=======
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_SECRET: signingSecret } });
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    const { response, result } = responseHarness();

    await handlers.activate(request('POST', { key: 'trial-key', hwid: 'device-a' }), response);

    expect(client.rpc).toHaveBeenCalledWith('activate_license', {
      p_key: 'trial-key', p_hwid: 'device-a',
    });
    expect(result.status).toBe(200);
<<<<<<< HEAD
    expect(result.body).toMatchObject({
      valid: true,
      key: 'trial-key',
      hwid: 'device-a',
      plan: 'trial',
      expires_at: activeTrial.expires_at,
    });
    const signedPayload = JSON.stringify(['trial-key', 'device-a', 'trial', activeTrial.expires_at]);
    expect(result.body?.signed_payload).toBe(signedPayload);
    expect(signedPayload.endsWith('\n')).toBe(false);
    expect(verify(
      null,
      Buffer.from(signedPayload, 'utf8'),
      signingKeys.publicKey,
      Buffer.from(String(result.body?.signature), 'base64'),
    )).toBe(true);
=======
    expect(result.body).toMatchObject({ valid: true, plan: 'trial', expires_at: activeTrial.expires_at });
    expect(result.body?.signature).toBe(createHmac('sha256', signingSecret)
      .update(JSON.stringify(['trial-key', 'device-a', 'trial', activeTrial.expires_at]))
      .digest('hex'));
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
  });

  it('returns invalid for an unbound or differently bound license as decided by the database', async () => {
    const client = clientWithRpc({ valid: false });
<<<<<<< HEAD
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey } });
=======
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_SECRET: signingSecret } });
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    const { response, result } = responseHarness();

    await handlers.activate(request('POST', { key: 'trial-key', hwid: 'device-b' }), response);

    expect(result.body).toEqual({ valid: false });
  });

  it('validates without requesting any activation or renewal operation', async () => {
    const client = clientWithRpc({ valid: true, license: activeTrial });
<<<<<<< HEAD
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey } });
=======
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_SECRET: signingSecret } });
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    const { response, result } = responseHarness();

    await handlers.validate(request('POST', { key: 'trial-key', hwid: 'device-a' }), response);

    expect(client.rpc).toHaveBeenCalledOnce();
    expect(client.rpc).toHaveBeenCalledWith('validate_license', {
      p_key: 'trial-key', p_hwid: 'device-a',
    });
<<<<<<< HEAD
    expect(result.body).toMatchObject({ valid: true, key: 'trial-key', hwid: 'device-a' });
  });

  it('logs validation RPC failures with request ID without logging license credentials', async () => {
    const client = clientWithRpc(null, { code: 'PGRST202', message: 'validate_license RPC not found' });
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, result } = responseHarness();

    await handlers.validate(request('POST', { key: 'private-test-key', hwid: 'private-test-hwid' }, {
      'x-vercel-id': 'iad1::request-123',
    }), response);

    expect(result.status).toBe(500);
    const entry = JSON.parse(String(log.mock.calls[0][0]));
    expect(entry).toMatchObject({
      event: 'license_api_failure',
      route: '/api/validate',
      stage: 'validate_license RPC',
      request_id: 'iad1::request-123',
      error: { code: 'PGRST202', message: 'validate_license RPC not found' },
    });
    expect(JSON.stringify(entry)).not.toContain('private-test-key');
    expect(JSON.stringify(entry)).not.toContain('private-test-hwid');
    log.mockRestore();
=======
    expect(result.body?.valid).toBe(true);
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
  });

  it('marks lifetime licenses and rejects invalid methods and malformed bodies', async () => {
    const lifetime = { ...activeTrial, plan: 'lifetime' as const, expires_at: null };
    const client = clientWithRpc({ valid: true, license: lifetime });
<<<<<<< HEAD
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey } });
=======
    const handlers = createLicenseHandlers({ client, env: { LICENSE_SIGNING_SECRET: signingSecret } });
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    const first = responseHarness();
    await handlers.validate(request('POST', { key: 'trial-key', hwid: 'device-a' }), first.response);
    expect(first.result.body).toMatchObject({ valid: true, lifetime: true, expires_at: null });

    const malformed = responseHarness();
    await handlers.activate(request('POST', { key: '', hwid: 'device-a' }), malformed.response);
    expect(malformed.result.status).toBe(400);

    const method = responseHarness();
    await handlers.validate(request('GET', {}), method.response);
    expect(method.result.status).toBe(405);
    expect(method.result.headers.Allow).toBe('POST');
  });

  it('requires the admin bearer secret and validates plan duration', async () => {
    const from = vi.fn();
    const client = { rpc: vi.fn(), from } as unknown as LicenseClient;
    const handlers = createLicenseHandlers({
      client,
      env: { ADMIN_SECRET: 'private-admin-secret' },
    });

    const unauthorized = responseHarness();
    await handlers.createKey(request('POST', { plan: 'trial', duration_hours: 1 }), unauthorized.response);
    expect(unauthorized.result.status).toBe(401);
    expect(from).not.toHaveBeenCalled();

    const invalid = responseHarness();
    await handlers.createKey(request('POST', { plan: 'trial', duration_hours: 0 }, {
      authorization: 'Bearer private-admin-secret',
    }), invalid.response);
    expect(invalid.result.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });

  it('creates a trial key only after admin authentication and persists its duration', async () => {
    const single = vi.fn().mockResolvedValue({ data: { key: 'random-key' }, error: null });
    const select = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select });
    const from = vi.fn().mockReturnValue({ insert });
    const client = { rpc: vi.fn(), from } as unknown as LicenseClient;
    const handlers = createLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.createKey(request('POST', { plan: 'trial', duration_hours: 48 }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(from).toHaveBeenCalledWith('licenses');
    expect(insert).toHaveBeenCalledWith({ key: expect.any(String), plan: 'trial', duration_hours: 48 });
    expect(result.status).toBe(201);
    expect(result.body).toEqual({ key: 'random-key', plan: 'trial' });
  });

  it('exchanges the admin secret for an HttpOnly session cookie used by key creation', async () => {
    const single = vi.fn().mockResolvedValue({ data: { key: 'session-key' }, error: null });
    const select = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select });
    const client = {
      rpc: vi.fn(),
      from: vi.fn().mockReturnValue({ insert }),
    } as unknown as LicenseClient;
    const env = { ADMIN_SECRET: 'private-admin-secret' };
    const sessionHandlers = createAdminSessionHandlers({ env });
    const login = responseHarness();

    await sessionHandlers.login(request('POST', { secret: env.ADMIN_SECRET }), login.response);

    expect(login.result.status).toBe(200);
    expect(login.result.body).toEqual({ authenticated: true });
    expect(login.result.headers['Set-Cookie']).toContain('HttpOnly');
    expect(login.result.headers['Set-Cookie']).toContain('SameSite=Strict');
    expect(login.result.headers['Set-Cookie']).not.toContain(env.ADMIN_SECRET);
    const cookieValue = login.result.headers['Set-Cookie'].split(';')[0];

    const handlers = createLicenseHandlers({ client, env });
    const created = responseHarness();
    await handlers.createKey(request('POST', { plan: 'lifetime' }, { cookie: cookieValue }), created.response);
    expect(created.result.status).toBe(201);
    expect(created.result.body).toEqual({ key: 'session-key', plan: 'lifetime' });

    const session = responseHarness();
    await sessionHandlers.session(request('GET', undefined, { cookie: cookieValue }), session.response);
    expect(session.result.body).toEqual({ authenticated: true });

    const logout = responseHarness();
    await sessionHandlers.logout(request('POST', undefined, { cookie: cookieValue }), logout.response);
    expect(logout.result.headers['Set-Cookie']).toContain('Max-Age=0');
  });

  it('protects the license inventory and lists rows only for an authenticated admin', async () => {
    const client = clientWithRpc([{ ...activeTrial, status: 'active', last_seen_at: null }]);
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const denied = responseHarness();
    await handlers.list(request('GET', undefined), denied.response);
    expect(denied.result.status).toBe(401);
    expect(client.rpc).not.toHaveBeenCalled();

    const allowed = responseHarness();
    await handlers.list(request('GET', undefined, { authorization: 'Bearer private-admin-secret' }), allowed.response);
    expect(client.rpc).toHaveBeenCalledWith('admin_list_licenses', {});
    expect(allowed.result.body?.licenses).toHaveLength(1);
  });

  it('creates a duration plan through the audited admin RPC', async () => {
    const client = clientWithRpc({ ...activeTrial, plan: 'day', duration_hours: 72 });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.create(request('POST', { plan: 'day', duration_hours: 72 }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('admin_create_license', {
      p_key: expect.any(String), p_plan: 'day', p_duration_hours: 72,
    });
    expect(result.status).toBe(201);
    expect(result.body?.license).toMatchObject({ plan: 'day', duration_hours: 72 });
  });

  it('updates plan, expiry, HWID, and revoke state through the admin RPC', async () => {
    const client = clientWithRpc({ ...activeTrial, plan: 'week', duration_hours: 168 });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();
    const req = {
      ...request('PATCH', {
        plan: 'week', duration_hours: 168, expires_at: '2026-12-12T12:00:00.000Z',
        revoked: false, hwid: 'device-new',
      }, { authorization: 'Bearer private-admin-secret' }),
      query: { key: 'trial-key' },
    } as ApiRequest;

    await handlers.update(req, response);

    expect(client.rpc).toHaveBeenCalledWith('admin_update_license', {
      p_key: 'trial-key', p_plan: 'week', p_duration_hours: 168,
      p_expires_at: '2026-12-12T12:00:00.000Z', p_revoked: false, p_hwid: 'device-new',
    });
    expect(result.status).toBe(200);
  });

  it('passes the chosen extension base and exposes audited action RPCs', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { ...activeTrial, expires_at: '2026-12-07T00:00:00.000Z' },
      error: null,
    });
    const client = { rpc, from: vi.fn() } as unknown as LicenseClient;
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const headers = { authorization: 'Bearer private-admin-secret' };
    const req = (action: string, method: string, body: unknown = undefined) => ({
      ...request(method, body, headers),
      query: { key: 'trial-key', action },
    }) as ApiRequest;
    const extend = responseHarness();
    await handlers.extend(req('extend', 'POST', { hours: 72, base: 'now' }), extend.response);
    expect(client.rpc).toHaveBeenCalledWith('admin_extend_license', {
      p_key: 'trial-key', p_hours: 72, p_base: 'now',
    });

    await handlers.revoke(req('revoke', 'POST'), responseHarness().response);
    await handlers.lifetime(req('lifetime', 'POST'), responseHarness().response);
    await handlers.resetHwid(req('reset-hwid', 'POST'), responseHarness().response);
    await handlers.audit(req('history', 'GET'), responseHarness().response);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'admin_extend_license', 'admin_revoke_license', 'admin_set_license_lifetime',
      'admin_reset_license_hwid', 'admin_list_license_audit',
    ]);
  });

  it('fails closed when the signing secret is missing', async () => {
    const client = clientWithRpc({ valid: true, license: activeTrial });
    const handlers = createLicenseHandlers({ client, env: {} });
    const { response, result } = responseHarness();

    await handlers.validate(request('POST', { key: 'trial-key', hwid: 'device-a' }), response);

    expect(result.status).toBe(500);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('rate limits activation when a distributed limiter is configured', async () => {
    const limiter = { limit: vi.fn().mockResolvedValue({ success: false }) };
    const client = clientWithRpc({ valid: false });
    const handlers = createLicenseHandlers({
      client,
<<<<<<< HEAD
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
=======
      env: { LICENSE_SIGNING_SECRET: signingSecret },
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
      rateLimiter: limiter,
    });
    const { response, result } = responseHarness();

    await handlers.activate(request('POST', { key: 'trial-key', hwid: 'device-a' }, {
      'x-forwarded-for': '203.0.113.8, 10.0.0.1',
    }), response);

    expect(limiter.limit).toHaveBeenCalledWith('203.0.113.8');
    expect(result.status).toBe(429);
    expect(client.rpc).not.toHaveBeenCalled();
  });
});