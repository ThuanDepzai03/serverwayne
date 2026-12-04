import { createAdminSessionHandlers, type ApiRequest, type ApiResponse } from '../_lib/license.js';
import { getAdminLoginRateLimiter } from '../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createAdminSessionHandlers({
      env: process.env,
      rateLimiter: getAdminLoginRateLimiter(),
    });
    return await handlers.login(req, res);
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
