import { createAdminTournamentHandlers } from '../../_lib/tournament.js';
import { getLicenseClient } from '../../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    return await createAdminTournamentHandlers({
      client: getLicenseClient(),
      env: process.env,
    }).markPayout(req, res);
  } catch (error) {
    logApiFailure(req, '/api/admin/tournament/payout', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
