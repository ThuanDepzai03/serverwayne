import { createDllClientHandlers } from '../_lib/dll.js';
import { getDllRateLimiter, getLicenseClient, getSupabaseClient } from '../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const supabase = getSupabaseClient();
    const handlers = createDllClientHandlers({
      client: getLicenseClient(),
      storage: supabase.storage,
      env: process.env,
      rateLimiter: getDllRateLimiter(),
    });
    return await handlers.list(req, res);
  } catch (error) {
    logApiFailure(req, '/api/dlls/list', 'handler exception', error);
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}
