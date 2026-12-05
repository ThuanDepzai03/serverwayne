import { createAdminLicenseHandlers, type ApiRequest, type ApiResponse } from '../../_lib/license.js';
import { getLicenseClient } from '../../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createAdminLicenseHandlers({ client: getLicenseClient(), env: process.env });
    if (req.method === 'GET') return await handlers.list(req, res);
    return await handlers.create(req, res);
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}