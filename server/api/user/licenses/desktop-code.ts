import { createCustomerHandlers, logCustomerApiFailure, type CustomerClient } from '../../_lib/customer.js';
import type { ApiRequest, ApiResponse } from '../../_lib/license.js';
import { getDesktopCodeRateLimiter, getSupabaseServerClient } from '../../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createCustomerHandlers({
      client: getSupabaseServerClient() as unknown as CustomerClient,
      env: process.env,
      desktopCodeRateLimiter: getDesktopCodeRateLimiter(),
    });
    return await handlers.createDesktopActivationCode(req, res);
  } catch (error) {
    logCustomerApiFailure(req, '/api/user/licenses/desktop-code', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
