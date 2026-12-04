<<<<<<< HEAD
import { createLicenseHandlers, logApiFailure, type ApiRequest, type ApiResponse } from './_lib/license.js';
=======
import { createLicenseHandlers, type ApiRequest, type ApiResponse } from './_lib/license.js';
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
import { getActivationRateLimiter, getLicenseClient } from './_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createLicenseHandlers({
      client: getLicenseClient(),
      env: process.env,
      rateLimiter: getActivationRateLimiter(),
    });
    return await handlers.activate(req, res);
<<<<<<< HEAD
  } catch (error) {
    logApiFailure(req, '/api/activate', 'handler exception', error);
=======
  } catch {
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}