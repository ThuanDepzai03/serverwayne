import { createAdminLicenseHandlers, type ApiRequest, type ApiResponse } from '../../../_lib/license.js';
import { getLicenseClient } from '../../../_lib/runtime.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const handlers = createAdminLicenseHandlers({ client: getLicenseClient(), env: process.env });
    const action = req.query?.action;
    if (action === 'revoke') return await handlers.revoke(req, res);
    if (action === 'extend') return await handlers.extend(req, res);
    if (action === 'lifetime') return await handlers.lifetime(req, res);
    if (action === 'reset-hwid') return await handlers.resetHwid(req, res);
    if (action === 'history') return await handlers.audit(req, res);
    res.setHeader('Allow', 'POST, GET');
    return res.status(404).json({ error: 'not_found' });
  } catch {
    return res.status(500).json({ error: 'internal_error' });
  }
}