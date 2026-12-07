import { createFpsHandlers } from '../_lib/fps.js';
import { getFpsRateLimiter, getLicenseClient, getSupabaseClient } from '../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const supabase = getSupabaseClient();
    const handlers = createFpsHandlers({
      client: getLicenseClient(),
      storage: supabase.storage,
      env: process.env,
      rateLimiter: getFpsRateLimiter(),
    });
    return await handlers.latest(req, res);
  } catch (error) {
    logApiFailure(req, '/api/fps/latest', 'handler exception', error);
    return res.status(500).json({ available: false, error: 'internal_error' });
  }
}
