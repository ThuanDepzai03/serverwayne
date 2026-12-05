import {
  authorizeAdminRequest,
  logApiFailure,
  type ApiRequest,
  type ApiResponse,
  type LicenseClient,
} from './license.js';

type TournamentHandlerOptions = {
  client: LicenseClient;
  env: NodeJS.ProcessEnv;
};

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  return res.status(status).json(body);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQuarterStart(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value &&
    parsed.getUTCDate() === 1 &&
    [0, 3, 6, 9].includes(parsed.getUTCMonth());
}

function readTeamNames(body: Record<string, unknown>): [string, string, string] | null {
  const values = [
    body.first_place_team,
    body.second_place_team,
    body.third_place_team,
  ];
  if (!values.every((value): value is string => typeof value === 'string')) return null;

  const teams = values.map((value) => value.trim());
  if (teams.some((team) => team.length === 0 || team.length > 80)) return null;
  if (new Set(teams.map((team) => team.toLowerCase())).size !== teams.length) return null;
  return [teams[0], teams[1], teams[2]];
}

export function createPublicTournamentHandler({ client }: Pick<TournamentHandlerOptions, 'client'>) {
  return async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }

    const { data, error } = await client.rpc('public_tournament_prizes', {});
    if (error) {
      logApiFailure(req, '/api/tournament/prizes', 'public_tournament_prizes RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!isRecord(data)) {
      logApiFailure(req, '/api/tournament/prizes', 'invalid public_tournament_prizes response', new Error('Invalid RPC response'));
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, data);
  };
}

export function createAdminTournamentHandlers({ client, env }: TournamentHandlerOptions) {
  const summary = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;

    const { data, error } = await client.rpc('admin_tournament_summary', {});
    if (error) {
      logApiFailure(req, '/api/admin/tournament', 'admin_tournament_summary RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!isRecord(data)) {
      logApiFailure(req, '/api/admin/tournament', 'invalid admin_tournament_summary response', new Error('Invalid RPC response'));
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, data);
  };

  const finalize = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    if (!isRecord(req.body) || !isQuarterStart(req.body.quarter_start)) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const teams = readTeamNames(req.body);
    if (!teams) return send(res, 400, { error: 'invalid_request' });

    const { data, error } = await client.rpc('admin_finalize_tournament', {
      p_quarter_start: req.body.quarter_start,
      p_first_place_team: teams[0],
      p_second_place_team: teams[1],
      p_third_place_team: teams[2],
    });
    if (error) {
      const message = isRecord(error) && typeof error.message === 'string' ? error.message : '';
      if (message === 'tournament_already_finalized') {
        return send(res, 409, { error: 'tournament_already_finalized' });
      }
      if (message === 'tournament_quarter_not_closed') {
        return send(res, 409, { error: 'tournament_quarter_not_closed' });
      }
      logApiFailure(req, '/api/admin/tournament/finalize', 'admin_finalize_tournament RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!isRecord(data)) {
      logApiFailure(req, '/api/admin/tournament/finalize', 'invalid admin_finalize_tournament response', new Error('Invalid RPC response'));
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { result: data });
  };

  const markPayout = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'method_not_allowed' });
    }
    if (!authorizeAdminRequest(req, res, env)) return;
    if (!isRecord(req.body) ||
      !isQuarterStart(req.body.quarter_start) ||
      !Number.isSafeInteger(req.body.place) ||
      Number(req.body.place) < 1 ||
      Number(req.body.place) > 3 ||
      (req.body.payment_reference !== undefined &&
        req.body.payment_reference !== null &&
        (typeof req.body.payment_reference !== 'string' || req.body.payment_reference.length > 120))) {
      return send(res, 400, { error: 'invalid_request' });
    }

    const reference = typeof req.body.payment_reference === 'string'
      ? req.body.payment_reference.trim() || null
      : null;
    const { data, error } = await client.rpc('admin_mark_tournament_payout', {
      p_quarter_start: req.body.quarter_start,
      p_place: req.body.place,
      p_payment_reference: reference,
    });
    if (error) {
      const message = isRecord(error) && typeof error.message === 'string' ? error.message : '';
      if (message === 'tournament_payout_already_marked') {
        return send(res, 409, { error: 'tournament_payout_already_marked' });
      }
      if (message === 'tournament_payout_not_found') {
        return send(res, 404, { error: 'tournament_payout_not_found' });
      }
      logApiFailure(req, '/api/admin/tournament/payout', 'admin_mark_tournament_payout RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    if (!isRecord(data)) {
      logApiFailure(req, '/api/admin/tournament/payout', 'invalid admin_mark_tournament_payout response', new Error('Invalid RPC response'));
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { payout: data });
  };

  return { summary, finalize, markPayout };
}
