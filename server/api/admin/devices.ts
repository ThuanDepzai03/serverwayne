import { createAdminLicenseHandlers, type ApiRequest, type ApiResponse } from '../_lib/license.js';
import { getLicenseClient } from '../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createAdminLicenseHandlers({ client: getLicenseClient(), env: process.env });
    return await handlers.listHwidBindings(req, res);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'admin_api_failure',
      route: '/api/admin/devices',
      error: error instanceof Error ? error.name : 'UnknownError',
    }));
    return res.status(500).json({ error: 'internal_error' });
  }
}
