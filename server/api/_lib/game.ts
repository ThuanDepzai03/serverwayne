import {
  isRecord,
  logApiFailure,
  validAdminSecret,
  validAdminSession,
  type ApiRequest,
  type ApiResponse,
} from './license.js';

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
};

function send(res: ApiResponse, status: number, body: Record<string, unknown>) {
  return res.status(status).json(body);
}

function readText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function createGameHandlers(client: RpcClient, env: NodeJS.ProcessEnv) {
  const authorized = (req: ApiRequest, res: ApiResponse) => {
    if (validAdminSecret(req, env.ADMIN_SECRET) || validAdminSession(req, env.ADMIN_SECRET)) return true;
    send(res, 401, { error: 'unauthorized' });
    return false;
  };

  const list = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' });
    if (!authorized(req, res)) return;
    const { data, error } = await client.rpc('admin_list_games', {});
    if (error) {
      logApiFailure(req, '/api/admin/games', 'admin_list_games RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, { games: data ?? [] });
  };

  const create = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' });
    if (!authorized(req, res)) return;
    if (!isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });
    const name = readText(req.body.name, 80);
    if (!name) return send(res, 400, { error: 'invalid_request' });
    const { data, error } = await client.rpc('admin_create_game', {
      p_name: name,
      p_slug: readText(req.body.slug, 80),
      p_process_name: readText(req.body.process_name, 200),
      p_active: req.body.active !== false,
    });
    if (error) {
      logApiFailure(req, '/api/admin/games', 'admin_create_game RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, result.error === 'slug_exists' ? 409 : 400, { error: result.error ?? 'invalid_request' });
    }
    return send(res, 201, { game: result.game });
  };

  const update = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'PATCH') return send(res, 405, { error: 'method_not_allowed' });
    if (!authorized(req, res)) return;
    if (!isRecord(req.body)) return send(res, 400, { error: 'invalid_request' });
    const id = typeof req.query?.id === 'string' ? req.query.id : null;
    const name = readText(req.body.name, 80);
    if (!id || !name) return send(res, 400, { error: 'invalid_request' });
    const { data, error } = await client.rpc('admin_update_game', {
      p_id: id,
      p_name: name,
      p_slug: readText(req.body.slug, 80),
      p_process_name: readText(req.body.process_name, 200),
      p_active: typeof req.body.active === 'boolean' ? req.body.active : null,
    });
    if (error) {
      logApiFailure(req, '/api/admin/games/[id]', 'admin_update_game RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    if (result.ok !== true) {
      return send(res, result.error === 'not_found' ? 404 : result.error === 'slug_exists' ? 409 : 400,
        { error: result.error ?? 'invalid_request' });
    }
    return send(res, 200, { game: result.game });
  };

  const remove = async (req: ApiRequest, res: ApiResponse) => {
    if (req.method !== 'DELETE') return send(res, 405, { error: 'method_not_allowed' });
    if (!authorized(req, res)) return;
    const id = typeof req.query?.id === 'string' ? req.query.id : null;
    if (!id) return send(res, 400, { error: 'invalid_request' });
    const { data, error } = await client.rpc('admin_delete_game', { p_id: id });
    if (error) {
      logApiFailure(req, '/api/admin/games/[id]', 'admin_delete_game RPC', error);
      return send(res, 500, { error: 'internal_error' });
    }
    const result = isRecord(data) ? data : {};
    return result.ok === true
      ? send(res, 200, { deleted: true })
      : send(res, 404, { error: 'not_found' });
  };

  return { list, create, update, remove };
}
