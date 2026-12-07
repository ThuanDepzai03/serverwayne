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
    if (req.method === 'DELETE') return await handlers.remove(req, res);
    if (req.method === 'POST') return await handlers.finalize(req, res);
    return await handlers.update(req, res);
  } catch (error) {
    logApiFailure(req, '/api/admin/dlls/[id]', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
