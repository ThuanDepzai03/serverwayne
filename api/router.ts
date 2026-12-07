import activate from '../server/api/activate.js';
import trial from '../server/api/trial.js';
import validate from '../server/api/validate.js';
import adminCreateKey from '../server/api/admin/create-key.js';
import adminLogin from '../server/api/admin/login.js';
import adminLogout from '../server/api/admin/logout.js';
import adminOrders from '../server/api/admin/orders.js';
import adminOrder from '../server/api/admin/orders/[id].js';
import adminTournament from '../server/api/admin/tournament.js';
import adminTournamentFinalize from '../server/api/admin/tournament/finalize.js';
import adminTournamentPayout from '../server/api/admin/tournament/payout.js';
import adminSession from '../server/api/admin/session.js';
import adminDevices from '../server/api/admin/devices.js';
import adminLicenses from '../server/api/admin/licenses/index.js';
import adminLicense from '../server/api/admin/licenses/[key].js';
import adminLicenseAction from '../server/api/admin/licenses/[key]/[action].js';
import authLogin from '../server/api/auth/login.js';
import authRegister from '../server/api/auth/register.js';
import shareCreate from '../server/api/share/create.js';
import shareReward from '../server/api/share/reward.js';
import shareLink from '../server/api/share/[code].js';
import userDashboard from '../server/api/user/dashboard.js';
import userOrders from '../server/api/user/orders.js';
import userLicenseLink from '../server/api/user/licenses/link.js';
import userLicenseActivate from '../server/api/user/licenses/activate.js';
import userLicenseValidate from '../server/api/user/licenses/validate.js';
import userDesktopCode from '../server/api/user/licenses/desktop-code.js';
import userDesktopExchange from '../server/api/user/licenses/desktop-exchange.js';
import userDesktopValidate from '../server/api/user/licenses/desktop-validate.js';
import tournamentPrizes from '../server/api/tournament/prizes.js';
import licenseSigningPublicKey from '../server/api/license/signing-public-key.js';
import dllList from '../server/api/dlls/list.js';
import dllDownload from '../server/api/dlls/download.js';
import adminDlls from '../server/api/admin/dlls/index.js';
import adminDll from '../server/api/admin/dlls/[id].js';
import adminGames from '../server/api/admin/games/index.js';
import adminGame from '../server/api/admin/games/[id].js';
import adminFps from '../server/api/admin/fps/index.js';
import adminFpsRelease from '../server/api/admin/fps/[id].js';
import fpsLatest from '../server/api/fps/latest.js';
import type { ApiRequest, ApiResponse } from '../server/api/_lib/license.js';

type RouteHandler = (req: ApiRequest, res: ApiResponse) => Promise<unknown>;

const staticRoutes: Record<string, RouteHandler> = {
  activate,
  trial,
  validate,
  'auth/login': authLogin,
  'auth/register': authRegister,
  'admin/create-key': adminCreateKey,
  'admin/login': adminLogin,
  'admin/logout': adminLogout,
  'admin/orders': adminOrders,
  'admin/tournament': adminTournament,
  'admin/tournament/finalize': adminTournamentFinalize,
  'admin/tournament/payout': adminTournamentPayout,
  'admin/session': adminSession,
  'admin/devices': adminDevices,
  'admin/licenses': adminLicenses,
  'share/create': shareCreate,
  'share/reward': shareReward,
  'user/dashboard': userDashboard,
  'user/orders': userOrders,
  'user/licenses/link': userLicenseLink,
  'user/licenses/activate': userLicenseActivate,
  'user/licenses/validate': userLicenseValidate,
  'user/licenses/desktop-code': userDesktopCode,
  'user/licenses/desktop-exchange': userDesktopExchange,
  'user/licenses/desktop-validate': userDesktopValidate,
  'license/signing-public-key': licenseSigningPublicKey,
  'tournament/prizes': tournamentPrizes,
  'dlls/list': dllList,
  'dlls/download': dllDownload,
  'admin/dlls': adminDlls,
  'admin/games': adminGames,
  'admin/fps': adminFps,
  'fps/latest': fpsLatest,
};

function getPathSegments(req: ApiRequest): string[] {
  const path = req.query?.path;
  if (Array.isArray(path)) return path.flatMap((segment) => segment.split('/')).filter(Boolean);
  if (typeof path === 'string') return path.split('/').filter(Boolean);

  const urlPath = req.url ? new URL(req.url, 'http://localhost').pathname : '';
  return urlPath.replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  let segments: string[];
  try {
    segments = getPathSegments(req);
  } catch {
    return res.status(400).json({ error: 'invalid_request' });
  }

  const query = { ...req.query };
  delete query.path;
  req.query = query;

  const route = segments.join('/');
  let routeHandler = staticRoutes[route];

  if (!routeHandler && segments[0] === 'share' && segments.length === 2) {
    req.query.code = segments[1];
    routeHandler = shareLink;
  } else if (segments[0] === 'admin' && segments[1] === 'orders' && segments.length === 3) {
    req.query.id = segments[2];
    routeHandler = adminOrder;
  } else if (segments[0] === 'admin' && segments[1] === 'licenses' && segments.length === 3) {
    req.query.key = segments[2];
    routeHandler = adminLicense;
  } else if (segments[0] === 'admin' && segments[1] === 'licenses' && segments.length === 4) {
    req.query.key = segments[2];
    req.query.action = segments[3];
    routeHandler = adminLicenseAction;
  } else if (segments[0] === 'admin' && segments[1] === 'dlls' && segments.length === 3) {
    req.query.id = segments[2];
    routeHandler = adminDll;
  } else if (segments[0] === 'admin' && segments[1] === 'games' && segments.length === 3) {
    req.query.id = segments[2];
    routeHandler = adminGame;
  } else if (segments[0] === 'admin' && segments[1] === 'fps' && segments.length === 3) {
    req.query.id = segments[2];
    routeHandler = adminFpsRelease;
  }

  if (!routeHandler) return res.status(404).json({ error: 'not_found' });
  return routeHandler(req, res);
}
