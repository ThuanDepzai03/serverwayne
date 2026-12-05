import { randomBytes } from 'node:crypto';
import type { ApiRequest, ApiResponse } from './_lib/license.js';
import { logCustomerApiFailure } from './_lib/customer.js';
import { getLicenseClient, getTrialRateLimiter } from './_lib/runtime.js';
import { hashHwid, hashLegacyHwid, isValidHwid, normalizeHwid } from './_lib/hwid.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  if (!isRecord(req.body) ||
      typeof req.body.hwid !== 'string' ||
      typeof req.body.key !== 'string' ||
      req.body.key.length > 128) {
    return res.status(400).json({ ok: false, error: 'invalid_request' });
  }

  const rawHwid = typeof req.body.hwid === 'string' ? req.body.hwid.trim() : '';
  const hwid = normalizeHwid(rawHwid);
  const secret = process.env.HWID_HASH_SECRET;
  if (!isValidHwid(hwid)) {
    return res.status(400).json({ ok: false, error: 'invalid_request' });
  }
  if (!secret) return res.status(503).json({ ok: false, error: 'trial_not_configured' });

  try {
    const hwidHash = hashHwid(hwid, secret);
    const forwardedFor = req.headers['x-forwarded-for'];
    const ip = typeof forwardedFor === 'string' ? forwardedFor.split(',')[0].trim() : 'unknown';
    const limiter = getTrialRateLimiter();
    if (limiter) {
      const [ipLimit, hwidLimit] = await Promise.all([
        limiter.limit(ip),
        limiter.limit(`${ip}:${hwidHash}`),
      ]);
      if (!ipLimit.success || !hwidLimit.success) {
        return res.status(429).json({ ok: false, error: 'rate_limited' });
      }
    }

    const client = getLicenseClient();
    const { data, error } = await client.rpc('create_or_get_trial', {
      p_key: randomBytes(24).toString('base64url'),
      p_hwid_hash: hwidHash,
      p_legacy_hwid_hash: hashLegacyHwid(rawHwid, secret),
    });
    if (error) {
      logCustomerApiFailure(req, '/api/trial', 'create_or_get_trial RPC', error);
      return res.status(500).json({ ok: false, error: 'internal_error' });
    }
    if (!isRecord(data) || typeof data.key !== 'string') {
      return res.status(500).json({ ok: false, error: 'internal_error' });
    }

    const revoked = data.revoked === true;
    const expiresAt = typeof data.expires_at === 'string' ? data.expires_at : null;
    const remainingSeconds = expiresAt
      ? Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000))
      : null;
    if (revoked) {
      return res.status(200).json({
        ok: false, active: false, revoked: true, status: 'revoked',
        key: data.key, message: 'License revoked',
      });
    }
    if (remainingSeconds !== null && remainingSeconds <= 0) {
      return res.status(200).json({
        ok: false, active: false, expired: true, status: 'expired',
        key: data.key, message: 'License expired',
      });
    }

    return res.status(200).json({
      ok: true,
      active: true,
      status: data.plan === 'trial' ? 'trial' : 'active',
      plan: data.plan,
      key: data.key,
      expires_at: expiresAt,
      remaining_seconds: remainingSeconds,
      share_bonus_seconds: typeof data.share_bonus_hours === 'number' ? data.share_bonus_hours * 3600 : 0,
    });
  } catch (error) {
    logCustomerApiFailure(req, '/api/trial', 'handler exception', error);
    return res.status(500).json({ ok: false, error: 'internal_error' });
  }
}
