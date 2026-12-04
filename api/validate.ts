import { createLicenseHandlers, logApiFailure, type ApiRequest, type ApiResponse } from './_lib/license.js';
import { getLicenseClient } from './_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createLicenseHandlers({ client: getLicenseClient(), env: process.env });
    return await handlers.validate(req, res);
  } catch (error) {
    logApiFailure(req, '/api/validate', 'handler exception', error);
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}