import { createHmac, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createAdminLicenseHandlers,
  createLicenseSigningPublicKeyHandler,
  createAdminSessionHandlers,
  createLicenseHandlers,
  type ApiRequest,
  type ApiResponse,
  type LicenseClient,
} from '../server/api/_lib/license.js';
import { decryptHwid, encryptHwid } from '../server/api/_lib/hwid.js';

const signingKeys = generateKeyPairSync('ed25519');
const signingPrivateKey = signingKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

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
    rpc: vi.fn().mockImplementation(async (name: string) => (
      name === 'admin_capture_hwid_value'
        ? { data: { ok: true }, error: null }
        : { data, error }
    )),
    from: vi.fn(),
  } as unknown as LicenseClient;
}

const activeTrial = {
  id: '123e4567-e89b-42d3-a456-426614174000',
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
  it('exposes only the matching Ed25519 public key and rejects other methods', async () => {
    const handler = createLicenseSigningPublicKeyHandler({
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey },
    });
    const { response, result } = responseHarness();

    await handler(request('GET', undefined), response);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ algorithm: 'Ed25519' });
    expect(result.headers['Cache-Control']).toBe('no-store');
    expect(result.body?.public_key_pem).not.toContain('PRIVATE KEY');
    expect(createPublicKey(String(result.body?.public_key_pem)).export({ type: 'spki', format: 'der' }))
      .toEqual(signingKeys.publicKey.export({ type: 'spki', format: 'der' }));

    const method = responseHarness();
    await handler(request('POST', undefined), method.response);
    expect(method.result.status).toBe(405);
    expect(method.result.headers.Allow).toBe('GET');
  });

  it('returns an internal error when the signing key is missing', async () => {
    const handler = createLicenseSigningPublicKeyHandler({ env: {} });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, result } = responseHarness();

    await handler(request('GET', undefined), response);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: 'internal_error' });
    log.mockRestore();
  });

  it('activates only through the atomic database RPC and signs license claims', async () => {
    const client = clientWithRpc({ valid: true, license: activeTrial });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.activate(request('POST', {
      key: 'trial-key',
      hwid: 'device-a',
      client_protocol: 2,
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('activate_license', {
      p_key: 'trial-key',
      p_hwid_hash: createHmac('sha256', 'private-hash-secret').update('device-a').digest('hex'),
      p_client_protocol: 2,
    });
    expect(result.status).toBe(200);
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
  });

  it('returns invalid for an unbound or differently bound license as decided by the database', async () => {
    const client = clientWithRpc({ valid: false });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.activate(request('POST', { key: 'trial-key', hwid: 'device-b' }), response);

    expect(result.body).toEqual({ valid: false });
  });

  it('validates without requesting any activation or renewal operation', async () => {
    const client = clientWithRpc({ valid: true, license: activeTrial });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.validate(request('POST', {
      key: 'trial-key',
      hwid: 'device-a',
      client_protocol: 2,
    }), response);

    expect(client.rpc).toHaveBeenCalledTimes(2);
    expect(client.rpc).toHaveBeenNthCalledWith(1, 'validate_license', {
      p_key: 'trial-key',
      p_hwid_hash: createHmac('sha256', 'private-hash-secret').update('device-a').digest('hex'),
      p_client_protocol: 2,
    });
    expect(client.rpc).toHaveBeenNthCalledWith(2, 'admin_capture_hwid_value', {
      p_license_id: activeTrial.id,
      p_hwid_hash: createHmac('sha256', 'private-hash-secret').update('device-a').digest('hex'),
      p_hwid_encrypted: expect.any(String),
    });
    expect(result.body).toMatchObject({ valid: true, key: 'trial-key', hwid: 'device-a' });
  });

  it('uses the legacy protocol for older client requests and maps cutover refusals to 426', async () => {
    const client = clientWithRpc({ valid: false, error: 'client_update_required' });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.validate(request('POST', { key: 'trial-key', hwid: 'device-a' }), response);

    expect(client.rpc).toHaveBeenCalledWith('validate_license', {
      p_key: 'trial-key',
      p_hwid_hash: createHmac('sha256', 'private-hash-secret').update('device-a').digest('hex'),
      p_client_protocol: 1,
    });
    expect(result.status).toBe(426);
    expect(result.body).toEqual({ valid: false, error: 'client_update_required' });
  });

  it('logs validation RPC failures with request ID without logging license credentials', async () => {
    const client = clientWithRpc(null, { code: 'PGRST202', message: 'validate_license RPC not found' });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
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
      error: { code: 'PGRST202' },
    });
    expect(JSON.stringify(entry)).not.toContain('private-test-key');
    expect(JSON.stringify(entry)).not.toContain('private-test-hwid');
    log.mockRestore();
  });

  it('marks lifetime licenses and rejects invalid methods and malformed bodies', async () => {
    const lifetime = { ...activeTrial, plan: 'lifetime' as const, expires_at: null };
    const client = clientWithRpc({ valid: true, license: lifetime });
    const handlers = createLicenseHandlers({
      client,
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
    });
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

  it('defaults a trial key to 72 hours when no duration is provided', async () => {
    const single = vi.fn().mockResolvedValue({ data: { key: 'default-trial-key' }, error: null });
    const select = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select });
    const client = { rpc: vi.fn(), from: vi.fn().mockReturnValue({ insert }) } as unknown as LicenseClient;
    const handlers = createLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.createKey(request('POST', { plan: 'trial' }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(insert).toHaveBeenCalledWith({ key: expect.any(String), plan: 'trial', duration_hours: 72 });
    expect(result.status).toBe(201);
    expect(result.body).toEqual({ key: 'default-trial-key', plan: 'trial' });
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

  it('protects the HWID inventory and returns license/account bindings to admins', async () => {
    const binding = {
      hwid_fingerprint: '0123456789abcdef',
      hwid_encrypted: encryptHwid('device-a', 'private-hwid-secret'),
      keys_on_hwid: 2,
      key: 'license-key',
      plan: 'day',
      duration_hours: 24,
      duration_minutes: 1440,
      last_seen_at: '2026-12-07T00:00:00.000Z',
      account_email: 'user@example.com',
      account_user_id: 'user-id',
    };
    const client = clientWithRpc([binding]);
    const handlers = createAdminLicenseHandlers({
      client,
      env: { ADMIN_SECRET: 'private-admin-secret', HWID_HASH_SECRET: 'private-hwid-secret' },
    });
    const denied = responseHarness();
    await handlers.listHwidBindings(request('GET', undefined), denied.response);
    expect(denied.result.status).toBe(401);
    expect(client.rpc).not.toHaveBeenCalled();

    const allowed = responseHarness();
    await handlers.listHwidBindings(request('GET', undefined, {
      authorization: 'Bearer private-admin-secret',
    }), allowed.response);
    expect(client.rpc).toHaveBeenCalledWith('admin_list_hwid_bindings', {});
    expect(allowed.result.body?.bindings).toEqual([{
      hwid_fingerprint: binding.hwid_fingerprint,
      hwid_value: 'device-a',
      keys_on_hwid: binding.keys_on_hwid,
      key: binding.key,
      plan: binding.plan,
      duration_hours: binding.duration_hours,
      duration_minutes: binding.duration_minutes,
      last_seen_at: binding.last_seen_at,
      account_email: binding.account_email,
      account_user_id: binding.account_user_id,
    }]);
    expect(JSON.stringify(allowed.result.body)).not.toContain('hwid_encrypted');
  });

  it('encrypts raw HWIDs with authenticated encryption and rejects tampering', () => {
    const encrypted = encryptHwid('  device-a  ', 'private-hwid-secret');
    expect(decryptHwid(encrypted, 'private-hwid-secret')).toBe('device-a');
    const [version, iv, tag, data] = encrypted.split('.');
    const tamperedTag = `${tag[0] === 'A' ? 'B' : 'A'}${tag.slice(1)}`;
    expect(() => decryptHwid([version, iv, tamperedTag, data].join('.'), 'private-hwid-secret')).toThrow();
  });

  it('creates a duration plan with edition and exact minutes through the audited admin RPC', async () => {
    const client = clientWithRpc({
      ...activeTrial, plan: 'day', duration_hours: 0, duration_minutes: 5, edition: 'internal',
    });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.create(request('POST', { plan: 'day', duration_minutes: 5, edition: 'internal' }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('admin_create_license', {
      p_key: expect.any(String), p_plan: 'day', p_duration_minutes: 5, p_edition: 'internal',
    });
    expect(result.status).toBe(201);
    expect(result.body?.license).toMatchObject({
      plan: 'day', duration_hours: 0, duration_minutes: 5, edition: 'internal',
    });
  });

  it('accepts Both editions for admin-created universal licenses', async () => {
    const client = clientWithRpc({ ...activeTrial, plan: 'hour', edition: 'both', duration_minutes: 60 });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.create(request('POST', { plan: 'hour', duration_minutes: 60, edition: 'both' }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('admin_create_license', {
      p_key: expect.any(String), p_plan: 'hour', p_duration_minutes: 60, p_edition: 'both',
    });
    expect(result.status).toBe(201);
  });

  it('rejects invalid edition and minute durations before calling the create RPC', async () => {
    const client = clientWithRpc(activeTrial);
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });

    for (const body of [
      { plan: 'day', duration_minutes: 0, edition: 'internal' },
      { plan: 'day', duration_minutes: 5, edition: 'unknown' },
    ]) {
      const { response, result } = responseHarness();
      await handlers.create(request('POST', body, {
        authorization: 'Bearer private-admin-secret',
      }), response);
      expect(result.status).toBe(400);
    }

    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('keeps the existing hours-only create payload compatible as External', async () => {
    const client = clientWithRpc(activeTrial);
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.create(request('POST', { plan: 'day', duration_hours: 24 }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('admin_create_license', {
      p_key: expect.any(String), p_plan: 'day', p_duration_minutes: 1440, p_edition: 'external',
    });
    expect(result.status).toBe(201);
  });

  it('creates year licenses through the audited admin RPC', async () => {
    const client = clientWithRpc({ ...activeTrial, plan: 'year', duration_hours: 8760 });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();

    await handlers.create(request('POST', { plan: 'year', duration_minutes: 525600, edition: 'external' }, {
      authorization: 'Bearer private-admin-secret',
    }), response);

    expect(client.rpc).toHaveBeenCalledWith('admin_create_license', {
      p_key: expect.any(String), p_plan: 'year', p_duration_minutes: 525600, p_edition: 'external',
    });
    expect(result.status).toBe(201);
    expect(result.body?.license).toMatchObject({ plan: 'year', duration_hours: 8760 });
  });

  it('updates plan, expiry, device limit, and revoke state through the admin RPC', async () => {
    const client = clientWithRpc({ ...activeTrial, plan: 'week', duration_hours: 168 });
    const handlers = createAdminLicenseHandlers({ client, env: { ADMIN_SECRET: 'private-admin-secret' } });
    const { response, result } = responseHarness();
    const req = {
      ...request('PATCH', {
        plan: 'week', duration_minutes: 10080, expires_at: '2026-12-12T12:00:00.000Z',
        revoked: false, max_hwid_count: 4,
      }, { authorization: 'Bearer private-admin-secret' }),
      query: { key: 'trial-key' },
    } as ApiRequest;

    await handlers.update(req, response);

    expect(client.rpc).toHaveBeenCalledWith('admin_update_license_minutes', {
      p_key: 'trial-key', p_plan: 'week', p_duration_minutes: 10080,
      p_expires_at: '2026-12-12T12:00:00.000Z', p_revoked: false, p_max_hwid_count: 4,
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
      env: { LICENSE_SIGNING_PRIVATE_KEY: signingPrivateKey, HWID_HASH_SECRET: 'private-hash-secret' },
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