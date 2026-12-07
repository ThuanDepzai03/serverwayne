import { createGameHandlers } from '../../_lib/game.js';
import { getLicenseClient } from '../../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createGameHandlers(getLicenseClient(), process.env);
    if (req.method === 'DELETE') return await handlers.remove(req, res);
    return await handlers.update(req, res);
  } catch (error) {
    logApiFailure(req, '/api/admin/games/[id]', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
