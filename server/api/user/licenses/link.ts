import { createCustomerHandlers, logCustomerApiFailure, type CustomerClient } from '../../_lib/customer.js';
import type { ApiRequest, ApiResponse } from '../../_lib/license.js';
import { getCustomerActionRateLimiter, getSupabaseServerClient } from '../../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const client = getSupabaseServerClient() as unknown as CustomerClient;
    return await createCustomerHandlers({
      client,
      env: process.env,
      rateLimiter: getCustomerActionRateLimiter(),
    }).linkLicense(req, res);
  } catch (error) {
    logCustomerApiFailure(req, '/api/user/licenses/link', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
