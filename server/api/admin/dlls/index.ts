import { createDllAdminHandlers } from '../../_lib/dll.js';
import { getLicenseClient, getSupabaseClient } from '../../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const supabase = getSupabaseClient();
    const handlers = createDllAdminHandlers({
      client: getLicenseClient(),
      storage: supabase.storage,
      env: process.env,
    });
    if (req.method === 'GET') return await handlers.list(req, res);
    return await handlers.create(req, res);
  } catch (error) {
    logApiFailure(req, '/api/admin/dlls', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
