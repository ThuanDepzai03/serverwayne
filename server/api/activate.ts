import { createLicenseHandlers, logApiFailure, type ApiRequest, type ApiResponse } from './_lib/license.js';
import { getActivationRateLimiter, getLicenseClient } from './_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createLicenseHandlers({
      client: getLicenseClient(),
      env: process.env,
      rateLimiter: getActivationRateLimiter(),
    });
    return await handlers.activate(req, res);
  } catch (error) {
    logApiFailure(req, '/api/activate', 'handler exception', error);
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}