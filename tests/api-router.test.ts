import { describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../server/api/_lib/license.js';

const mocks = vi.hoisted(() => ({
  shareCreate: vi.fn().mockResolvedValue(undefined),
  shareLink: vi.fn().mockResolvedValue(undefined),
  signingPublicKey: vi.fn().mockResolvedValue(undefined),
  desktopCode: vi.fn().mockResolvedValue(undefined),
  desktopExchange: vi.fn().mockResolvedValue(undefined),
  desktopValidate: vi.fn().mockResolvedValue(undefined),
  tournamentPrizes: vi.fn().mockResolvedValue(undefined),
  adminTournament: vi.fn().mockResolvedValue(undefined),
  adminTournamentFinalize: vi.fn().mockResolvedValue(undefined),
  adminTournamentPayout: vi.fn().mockResolvedValue(undefined),
  adminDevices: vi.fn().mockResolvedValue(undefined),
  adminFps: vi.fn().mockResolvedValue(undefined),
  adminFpsRelease: vi.fn().mockResolvedValue(undefined),
  fpsLatest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../server/api/share/create.js', () => ({ default: mocks.shareCreate }));
vi.mock('../server/api/share/[code].js', () => ({ default: mocks.shareLink }));
vi.mock('../server/api/license/signing-public-key.js', () => ({ default: mocks.signingPublicKey }));
vi.mock('../server/api/user/licenses/desktop-code.js', () => ({ default: mocks.desktopCode }));
vi.mock('../server/api/user/licenses/desktop-exchange.js', () => ({ default: mocks.desktopExchange }));
vi.mock('../server/api/user/licenses/desktop-validate.js', () => ({ default: mocks.desktopValidate }));
vi.mock('../server/api/tournament/prizes.js', () => ({ default: mocks.tournamentPrizes }));
vi.mock('../server/api/admin/tournament.js', () => ({ default: mocks.adminTournament }));
vi.mock('../server/api/admin/tournament/finalize.js', () => ({ default: mocks.adminTournamentFinalize }));
vi.mock('../server/api/admin/tournament/payout.js', () => ({ default: mocks.adminTournamentPayout }));
vi.mock('../server/api/admin/devices.js', () => ({ default: mocks.adminDevices }));
vi.mock('../server/api/admin/fps/index.js', () => ({ default: mocks.adminFps }));
vi.mock('../server/api/admin/fps/[id].js', () => ({ default: mocks.adminFpsRelease }));
vi.mock('../server/api/fps/latest.js', () => ({ default: mocks.fpsLatest }));

import handler from '../api/router.js';

function responseHarness() {
  const result: { status?: number; body?: Record<string, unknown> } = {};
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; return this; },
    setHeader() { return this; },
  } as unknown as ApiResponse;
  return { response, result };
}

describe('Vercel API catch-all router', () => {
  it('keeps the static share-create endpoint distinct from share-code lookup', async () => {
    const req = {
      method: 'POST',
      headers: {},
      query: { path: ['share', 'create'] },
    } as ApiRequest;
    const { response } = responseHarness();

    await handler(req, response);

    expect(mocks.shareCreate).toHaveBeenCalledWith(req, response);
    expect(mocks.shareLink).not.toHaveBeenCalled();
  });

  it('passes a dynamic share code through to the existing lookup handler', async () => {
    const req = {
      method: 'GET',
      headers: {},
      query: { path: ['share', 'sample-code'] },
    } as ApiRequest;
    const { response } = responseHarness();

    await handler(req, response);

    expect(req.query?.code).toBe('sample-code');
    expect(mocks.shareLink).toHaveBeenCalledWith(req, response);
  });

  it('routes signing public-key discovery through the shared function', async () => {
    const req = {
      method: 'GET',
      headers: {},
      query: { path: ['license', 'signing-public-key'] },
    } as ApiRequest;
    const { response } = responseHarness();

    await handler(req, response);

    expect(mocks.signingPublicKey).toHaveBeenCalledWith(req, response);
  });

  it('routes public and admin tournament endpoints', async () => {
    const publicRequest = {
      method: 'GET',
      headers: {},
      query: { path: ['tournament', 'prizes'] },
    } as ApiRequest;
    const adminRequest = {
      method: 'GET',
      headers: {},
      query: { path: ['admin', 'tournament'] },
    } as ApiRequest;
    const finalizeRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['admin', 'tournament', 'finalize'] },
    } as ApiRequest;
    const payoutRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['admin', 'tournament', 'payout'] },
    } as ApiRequest;
    const publicResponse = responseHarness();
    const adminResponse = responseHarness();
    const finalizeResponse = responseHarness();
    const payoutResponse = responseHarness();

    await handler(publicRequest, publicResponse.response);
    await handler(adminRequest, adminResponse.response);
    await handler(finalizeRequest, finalizeResponse.response);
    await handler(payoutRequest, payoutResponse.response);

    expect(mocks.tournamentPrizes).toHaveBeenCalledWith(publicRequest, publicResponse.response);
    expect(mocks.adminTournament).toHaveBeenCalledWith(adminRequest, adminResponse.response);
    expect(mocks.adminTournamentFinalize).toHaveBeenCalledWith(finalizeRequest, finalizeResponse.response);
    expect(mocks.adminTournamentPayout).toHaveBeenCalledWith(payoutRequest, payoutResponse.response);
  });

  it('routes the admin HWID inventory endpoint', async () => {
    const req = {
      method: 'GET',
      headers: {},
      query: { path: ['admin', 'devices'] },
    } as ApiRequest;
    const { response } = responseHarness();

    await handler(req, response);

    expect(mocks.adminDevices).toHaveBeenCalledWith(req, response);
  });

  it('routes FPS release APIs', async () => {
    const adminRequest = {
      method: 'GET',
      headers: {},
      query: { path: ['admin', 'fps'] },
    } as ApiRequest;
    const releaseRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['admin', 'fps', 'release-1'] },
    } as ApiRequest;
    const clientRequest = {
      method: 'GET',
      headers: {},
      query: { path: ['fps', 'latest'] },
    } as ApiRequest;
    const adminResponse = responseHarness();
    const releaseResponse = responseHarness();
    const clientResponse = responseHarness();

    await handler(adminRequest, adminResponse.response);
    await handler(releaseRequest, releaseResponse.response);
    await handler(clientRequest, clientResponse.response);

    expect(mocks.adminFps).toHaveBeenCalledWith(adminRequest, adminResponse.response);
    expect(releaseRequest.query?.id).toBe('release-1');
    expect(mocks.adminFpsRelease).toHaveBeenCalledWith(releaseRequest, releaseResponse.response);
    expect(mocks.fpsLatest).toHaveBeenCalledWith(clientRequest, clientResponse.response);
  });

  it('routes desktop-code, exchange, and validation through the shared function', async () => {
    const codeRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['user', 'licenses', 'desktop-code'] },
    } as ApiRequest;
    const exchangeRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['user', 'licenses', 'desktop-exchange'] },
    } as ApiRequest;
    const validateRequest = {
      method: 'POST',
      headers: {},
      query: { path: ['user', 'licenses', 'desktop-validate'] },
    } as ApiRequest;
    const codeResponse = responseHarness();
    const exchangeResponse = responseHarness();
    const validateResponse = responseHarness();

    await handler(codeRequest, codeResponse.response);
    await handler(exchangeRequest, exchangeResponse.response);
    await handler(validateRequest, validateResponse.response);

    expect(mocks.desktopCode).toHaveBeenCalledWith(codeRequest, codeResponse.response);
    expect(mocks.desktopExchange).toHaveBeenCalledWith(exchangeRequest, exchangeResponse.response);
    expect(mocks.desktopValidate).toHaveBeenCalledWith(validateRequest, validateResponse.response);
  });
});
