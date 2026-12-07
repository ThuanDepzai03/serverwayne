import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export function getAuthRedirectUrl(path: string) {
  const configuredOrigin = import.meta.env.VITE_AUTH_REDIRECT_URL;
  const origin = configuredOrigin ? new URL(configuredOrigin).origin : window.location.origin;
  return new URL(path, origin).toString();
}

export const supabase = url && anonKey
  ? createClient(url, anonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        persistSession: true,
      },
    })
  : null;
