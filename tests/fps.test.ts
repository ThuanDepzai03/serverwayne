import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ApiRequest, ApiResponse } from '../server/api/_lib/license.js';
import { createFpsHandlers } from '../server/api/_lib/fps.js';

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

function responseHarness() {
  const result: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } = { headers: {} };
  const response = {
    status(code: number) { result.status = code; return this; },
    json(body: Record<string, unknown>) { result.body = body; return this; },
    setHeader(name: string, value: string) { result.headers[name] = value; return this; },
  } as unknown as ApiResponse;
  return { response, result };
}

function handlers(rpc: Rpc) {
  const storage = {
    from: vi.fn(() => ({
      createSignedUploadUrl: vi.fn().mockResolvedValue({
        data: { token: 'upload-token', signedUrl: 'https://storage.example/upload' },
        error: null,
      }),
      createSignedUrl: vi.fn().mockResolvedValue({
        data: { signedUrl: 'https://storage.example/download' },
        error: null,
      }),
      remove: vi.fn().mockResolvedValue({ data: [], error: null }),
    })),
  } as unknown as SupabaseClient['storage'];
  return {
    handler: createFpsHandlers({
      client: { rpc },
      storage,
      env: { ADMIN_SECRET: 'secret' },
    }),
    storage,
  };
}

const adminHeaders = { authorization: 'Bearer secret' };

describe('FPS app release API', () => {
  it('requires an authenticated admin for release uploads', async () => {
    const rpc = vi.fn<Rpc>();
    const { handler } = handlers(rpc);
    const request = {
      method: 'POST',
      headers: {},
      body: {
        version: '1.0.0',
        file_name: 'FPSCounter.exe',
        size_bytes: 10,
        sha256: 'a'.repeat(64),
      },
    } as ApiRequest;
    const { response, result } = responseHarness();

    await handler.create(request, response);

    expect(result.status).toBe(401);
    expect(result.body).toEqual({ error: 'unauthorized' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects non-executable uploads before creating a release', async () => {
    const rpc = vi.fn<Rpc>();
    const { handler } = handlers(rpc);
    const request = {
      method: 'POST',
      headers: adminHeaders,
      body: {
        version: '1.0.0',
        file_name: 'library.dll',
        size_bytes: 10,
        sha256: 'a'.repeat(64),
      },
    } as ApiRequest;
    const { response, result } = responseHarness();

    await handler.create(request, response);

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: 'invalid_request' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('creates a pending upload using a private signed-storage URL', async () => {
    const rpc = vi.fn<Rpc>().mockResolvedValue({
      data: { ok: true, release: { id: 'release-1' } },
      error: null,
    });
    const { handler, storage } = handlers(rpc);
    const request = {
      method: 'POST',
      headers: adminHeaders,
      body: {
        version: '1.0.0',
        release_notes: 'Initial release',
        file_name: 'FPSCounter.exe',
        size_bytes: 10,
        sha256: 'a'.repeat(64),
      },
    } as ApiRequest;
    const { response, result } = responseHarness();

    await handler.create(request, response);

    expect(result.status).toBe(201);
    expect(result.body?.upload).toEqual({
      path: expect.stringMatching(/^releases\/[0-9a-f-]+\/FPSCounter\.exe$/),
      token: 'upload-token',
    });
    expect(rpc).toHaveBeenCalledWith('admin_create_fps_release', expect.objectContaining({
      p_version: '1.0.0',
      p_file_name: 'FPSCounter.exe',
    }));
    expect(storage.from).toHaveBeenCalledWith('fps-app');
  });

  it('returns only the active release with a short-lived signed download URL', async () => {
    const rpc = vi.fn<Rpc>().mockResolvedValue({
      data: {
        available: true,
        release: {
          version: '1.2.0',
          release_notes: 'FPS improvements',
          file_name: 'FPSCounter.exe',
          storage_path: 'releases/release-1/FPSCounter.exe',
          size_bytes: 10,
          sha256: 'a'.repeat(64),
          updated_at: '2026-12-08T00:00:00Z',
        },
      },
      error: null,
    });
    const { handler, storage } = handlers(rpc);
    const request = { method: 'GET', headers: {} } as ApiRequest;
    const { response, result } = responseHarness();

    await handler.latest(request, response);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      available: true,
      release: {
        version: '1.2.0',
        download_url: 'https://storage.example/download',
      },
    });
    expect(rpc).toHaveBeenCalledWith('client_latest_fps_release', {});
    expect(storage.from).toHaveBeenCalledWith('fps-app');
  });
});
