<<<<<<< HEAD
import { createLicenseHandlers, logApiFailure, type ApiRequest, type ApiResponse } from './_lib/license.js';
=======
import { createLicenseHandlers, type ApiRequest, type ApiResponse } from './_lib/license.js';
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
import { getLicenseClient } from './_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createLicenseHandlers({ client: getLicenseClient(), env: process.env });
    return await handlers.validate(req, res);
<<<<<<< HEAD
  } catch (error) {
    logApiFailure(req, '/api/validate', 'handler exception', error);
=======
  } catch {
>>>>>>> 8888fd3ccdf46cd4f308804c2772be1cad711d85
    return res.status(500).json({ valid: false, error: 'internal_error' });
  }
}