import { createGameHandlers } from '../../_lib/game.js';
import { getLicenseClient } from '../../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createGameHandlers(getLicenseClient(), process.env);
    if (req.method === 'GET') return await handlers.list(req, res);
    return await handlers.create(req, res);
  } catch (error) {
    logApiFailure(req, '/api/admin/games', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
