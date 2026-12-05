import { describe, expect, it, vi } from 'vitest';
import {
  createAdminTournamentHandlers,
  createPublicTournamentHandler,
} from '../server/api/_lib/tournament.js';
import type { ApiRequest, ApiResponse, LicenseClient } from '../server/api/_lib/license.js';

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

function request(
  method: string,
  body?: unknown,
  authorization?: string,
): ApiRequest {
  return {
    method,
    body,
    headers: authorization ? { authorization } : {},
  } as ApiRequest;
}

function clientWithRpc(data: unknown = {}, error: unknown = null) {
  const rpc = vi.fn().mockResolvedValue({ data, error });
  return { client: { rpc, from: vi.fn() } as unknown as LicenseClient, rpc };
}

describe('quarterly tournament API handlers', () => {
  it('serves public prize data without exposing admin-only pool totals', async () => {
    const prizeData = {
      current: {
        quarter_start: '2026-10-01',
        status: 'estimated',
        prizes: [{ place: 1, amount_cents: 500 }],
      },
      history: [],
    };
    const fake = clientWithRpc(prizeData);
    const handler = createPublicTournamentHandler({ client: fake.client });
    const { response, result } = responseHarness();

    await handler(request('GET'), response);

    expect(fake.rpc).toHaveBeenCalledWith('public_tournament_prizes', {});
    expect(result.status).toBe(200);
    expect(result.body).toEqual(prizeData);
    expect(result.headers['Cache-Control']).toBe('no-store');
  });

  it('requires admin authorization before loading the private summary', async () => {
    const fake = clientWithRpc({ current: {} });
    const handlers = createAdminTournamentHandlers({
      client: fake.client,
      env: { ADMIN_SECRET: 'test-secret' },
    });
    const denied = responseHarness();

    await handlers.summary(request('GET'), denied.response);

    expect(denied.result.status).toBe(401);
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it('returns an error when the public prize RPC returns an invalid shape', async () => {
    const fake = clientWithRpc(null);
    const handler = createPublicTournamentHandler({ client: fake.client });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, result } = responseHarness();

    await handler(request('GET'), response);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: 'internal_error' });
    log.mockRestore();
  });

  it('validates quarter and winner inputs before finalizing a closed quarter', async () => {
    const fake = clientWithRpc({ finalized_at: '2027-01-02T00:00:00.000Z' });
    const handlers = createAdminTournamentHandlers({
      client: fake.client,
      env: { ADMIN_SECRET: 'test-secret' },
    });
    const auth = 'Bearer test-secret';

    for (const body of [
      { quarter_start: '2026-02-01', first_place_team: 'A', second_place_team: 'B', third_place_team: 'C' },
      { quarter_start: '2026-10-01', first_place_team: 'A', second_place_team: 'a', third_place_team: 'C' },
    ]) {
      const invalid = responseHarness();
      await handlers.finalize(request('POST', body, auth), invalid.response);
      expect(invalid.result.status).toBe(400);
    }
    expect(fake.rpc).not.toHaveBeenCalled();

    const success = responseHarness();
    await handlers.finalize(request('POST', {
      quarter_start: '2026-10-01',
      first_place_team: ' Team A ',
      second_place_team: 'Team B',
      third_place_team: 'Team C',
    }, auth), success.response);

    expect(fake.rpc).toHaveBeenCalledWith('admin_finalize_tournament', {
      p_quarter_start: '2026-10-01',
      p_first_place_team: 'Team A',
      p_second_place_team: 'Team B',
      p_third_place_team: 'Team C',
    });
    expect(success.result.status).toBe(200);
  });

  it('returns a conflict if another request already finalized the quarter', async () => {
    const fake = clientWithRpc(null, { message: 'tournament_already_finalized' });
    const handlers = createAdminTournamentHandlers({
      client: fake.client,
      env: { ADMIN_SECRET: 'test-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.finalize(request('POST', {
      quarter_start: '2026-10-01',
      first_place_team: 'Team A',
      second_place_team: 'Team B',
      third_place_team: 'Team C',
    }, 'Bearer test-secret'), response);

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: 'tournament_already_finalized' });
  });

  it('records a manual payout with an optional normalized transfer reference', async () => {
    const fake = clientWithRpc({ paid_at: '2027-01-02T00:00:00.000Z' });
    const handlers = createAdminTournamentHandlers({
      client: fake.client,
      env: { ADMIN_SECRET: 'test-secret' },
    });
    const { response, result } = responseHarness();

    await handlers.markPayout(request('POST', {
      quarter_start: '2026-07-01',
      place: 2,
      payment_reference: '  transfer-123  ',
    }, 'Bearer test-secret'), response);

    expect(fake.rpc).toHaveBeenCalledWith('admin_mark_tournament_payout', {
      p_quarter_start: '2026-07-01',
      p_place: 2,
      p_payment_reference: 'transfer-123',
    });
    expect(result.status).toBe(200);
  });

  it('rejects invalid payout places and reports duplicate payout updates as conflicts', async () => {
    const fake = clientWithRpc(null, { message: 'tournament_payout_already_marked' });
    const handlers = createAdminTournamentHandlers({
      client: fake.client,
      env: { ADMIN_SECRET: 'test-secret' },
    });
    const invalid = responseHarness();

    await handlers.markPayout(request('POST', {
      quarter_start: '2026-07-01',
      place: 4,
      payment_reference: '',
    }, 'Bearer test-secret'), invalid.response);
    expect(invalid.result.status).toBe(400);
    expect(fake.rpc).not.toHaveBeenCalled();

    const duplicate = responseHarness();
    await handlers.markPayout(request('POST', {
      quarter_start: '2026-07-01',
      place: 2,
    }, 'Bearer test-secret'), duplicate.response);
    expect(duplicate.result.status).toBe(409);
    expect(duplicate.result.body).toEqual({ error: 'tournament_payout_already_marked' });
  });
});
