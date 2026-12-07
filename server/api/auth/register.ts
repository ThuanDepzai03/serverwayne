import { createClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { isValidHwid, normalizeHwid, hashHwid, hashLegacyHwid } from '../_lib/hwid.js';
import { getLicenseClient } from '../_lib/runtime.js';
import type { ApiRequest, ApiResponse } from '../_lib/license.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (!isRecord(req.body)) return res.status(400).json({ ok: false, error: 'invalid_request' });

  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 320) : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const hwid = typeof req.body.hwid === 'string' ? normalizeHwid(req.body.hwid) : '';
  if (!email.includes('@') || password.length < 6 || !isValidHwid(hwid)) {
    return res.status(400).json({ ok: false, error: 'invalid_request' });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return res.status(503).json({ ok: false, error: 'account_not_configured' });

  const auth = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await auth.auth.signUp({ email, password });
  if (error) {
    const message = error.message.toLowerCase();
    const code = message.includes('registered') || message.includes('exists') ? 'email_taken' : 'invalid_request';
    return res.status(400).json({ ok: false, error: code });
  }
  if (!data.user) return res.status(500).json({ ok: false, error: 'internal_error' });

  if (!data.session) {
    return res.status(200).json({ ok: false, error: 'email_confirmation_required' });
  }

  const secret = process.env.HWID_HASH_SECRET;
  if (!secret) return res.status(503).json({ ok: false, error: 'account_not_configured' });

  const client = getLicenseClient();
  const hwidHash = hashHwid(hwid, secret);
  const legacyHash = hashLegacyHwid(hwid, secret);
  const trialKey = randomBytes(24).toString('base64url');

  const created = await client.rpc('create_or_get_trial', {
    p_key: trialKey,
    p_hwid_hash: hwidHash,
    p_legacy_hwid_hash: legacyHash,
  });
  if (created.error || !isRecord(created.data) || typeof created.data.key !== 'string') {
    return res.status(500).json({ ok: false, error: 'internal_error' });
  }

  const key = created.data.key;
  const linked = await client.rpc('customer_link_license', { p_user_id: data.user.id, p_key: key });
  if (linked.error) return res.status(500).json({ ok: false, error: 'internal_error' });

  const license = await client.rpc('validate_license', { p_key: key, p_hwid_hash: hwidHash });
  const row = !license.error && isRecord(license.data) && isRecord(license.data.license)
    ? license.data.license
    : null;

  return res.status(200).json({
    ok: true,
    license: {
      key,
      plan: row && typeof row.plan === 'string' ? row.plan : 'trial',
      expires_at: row && typeof row.expires_at === 'string' ? row.expires_at : created.data.expires_at,
      expired: false,
    },
  });
}
