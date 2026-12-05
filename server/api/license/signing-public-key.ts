import {
  createLicenseSigningPublicKeyHandler,
  logApiFailure,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handleRequest = createLicenseSigningPublicKeyHandler({ env: process.env });
    return await handleRequest(req, res);
  } catch (error) {
    logApiFailure(req, '/api/license/signing-public-key', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
