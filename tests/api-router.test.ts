import { describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../server/api/_lib/license.js';

const mocks = vi.hoisted(() => ({
  shareCreate: vi.fn().mockResolvedValue(undefined),
  shareLink: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../server/api/share/create.js', () => ({ default: mocks.shareCreate }));
vi.mock('../server/api/share/[code].js', () => ({ default: mocks.shareLink }));

import handler from '../api/[...path].js';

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
});
