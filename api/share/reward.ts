import { createCustomerHandlers, logCustomerApiFailure, type CustomerClient } from '../_lib/customer.js';
import type { ApiRequest, ApiResponse } from '../_lib/license.js';
import { getCustomerActionRateLimiter, getSupabaseServerClient } from '../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const client = getSupabaseServerClient() as unknown as CustomerClient;
    const handlers = createCustomerHandlers({
      client,
      env: process.env,
      rateLimiter: getCustomerActionRateLimiter(),
    });
    return await handlers.claimShareReward(req, res);
  } catch (error) {
    logCustomerApiFailure(req, '/api/share/reward', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
