import { createPublicTournamentHandler } from '../_lib/tournament.js';
import { getLicenseClient } from '../_lib/runtime.js';
import { logApiFailure, type ApiRequest, type ApiResponse } from '../_lib/license.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    return await createPublicTournamentHandler({ client: getLicenseClient() })(req, res);
  } catch (error) {
    logApiFailure(req, '/api/tournament/prizes', 'handler exception', error);
    return res.status(500).json({ error: 'internal_error' });
  }
}
