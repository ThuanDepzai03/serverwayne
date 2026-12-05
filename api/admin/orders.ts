import { createAdminLicenseHandlers, type ApiRequest, type ApiResponse } from '../_lib/license.js';
import { getLicenseClient } from '../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    return await createAdminLicenseHandlers({ client: getLicenseClient(), env: process.env }).listOrders(req, res);
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}
