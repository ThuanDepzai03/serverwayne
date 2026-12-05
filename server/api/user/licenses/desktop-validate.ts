import { createCustomerHandlers, logCustomerApiFailure, type CustomerClient } from '../../_lib/customer.js';
import type { ApiRequest, ApiResponse } from '../../_lib/license.js';
import { getDesktopValidateRateLimiter, getSupabaseServerClient } from '../../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createCustomerHandlers({
      client: getSupabaseServerClient() as unknown as CustomerClient,
      env: process.env,
      desktopValidateRateLimiter: getDesktopValidateRateLimiter(),
    });
    return await handlers.validateDesktopLicense(req, res);
  } catch (error) {
    logCustomerApiFailure(req, '/api/user/licenses/desktop-validate', 'handler exception', error);
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}
