import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  Clock3,
  Copy,
  CreditCard,
  Download,
  Filter,
  KeyRound,
  LayoutGrid,
  LogOut,
  Plus,
  Play,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import { getAuthRedirectUrl, supabase } from './lib/supabase';
import { createDesktopActivationUrl } from './lib/desktop';
import { calculateUsdEquivalentCents } from './pricing';

type PortalPage = 'login' | 'register' | 'reset-password' | 'dashboard' | 'claim';
type LicenseStatus = 'active' | 'expired' | 'revoked' | 'unactivated';
type ShareLink = {
  code: string;
  expires_at: string;
  claim_count: number;
  max_claims: number;
  reward_days: number;
};
type CustomerLicense = {
  license_id: string;
  key: string;
  plan: string;
  edition: 'external' | 'internal' | 'both';
  duration_hours: number;
  expires_at: string | null;
  activated_at: string | null;
  revoked: boolean;
  created_at: string;
  share_bonus_hours: number;
  hwid_count: number;
  max_hwid_count: number;
  status: LicenseStatus;
  remaining_seconds: number | null;
  share_link?: ShareLink | null;
};
type PurchaseOrder = {
  id: string;
  plan_code: string;
  price_vnd: number;
  transfer_reference: string;
  status: 'pending' | 'approved' | 'rejected';
  license_key: string | null;
  created_at: string;
};
type DashboardData = {
  email: string | null;
  licenses: CustomerLicense[];
  orders: PurchaseOrder[];
  download_url: string;
};
type PaymentDetails = {
  bank_name: string;
  account_name: string;
  account_number: string;
  transfer_note: string;
};
type ApiResult = Record<string, unknown> & {
  error?: string;
  code?: string;
  license?: CustomerLicense;
  download_url?: string;
  licenses?: CustomerLicense[];
  orders?: PurchaseOrder[];
  order?: PurchaseOrder;
  payment?: PaymentDetails | null;
};

const adminTelegramUrl = 'https://t.me/+enKquWNQbLI1ZDE1';

const plans = [
  { code: 'universal_hour', edition: 'Wayne Universal · Both editions', name: 'One-time access', duration: '1 hour after first activation', price: 5000, description: 'One key unlocks Wayne External and Internal · Extreme at the same time.' },
  { code: 'day', edition: 'Wayne External', name: '1 day', duration: '24 hours', price: 5000 },
  { code: 'month', edition: 'Wayne External', name: '1 month', duration: '30 days', price: 60000 },
  { code: 'three_months', edition: 'Wayne External', name: '3 months', duration: '90 days', price: 120000, featured: true },
  { code: 'lifetime', edition: 'Wayne External', name: 'Lifetime', duration: 'Unlimited', price: 250000 },
  { code: 'internal_day', edition: 'Wayne Internal · Extreme', name: '1 day', duration: '24 hours', price: 10000 },
  { code: 'internal_month', edition: 'Wayne Internal · Extreme', name: '1 month', duration: '30 days', price: 120000 },
  { code: 'internal_three_months', edition: 'Wayne Internal · Extreme', name: '3 months', duration: '90 days', price: 240000, featured: true },
  { code: 'internal_lifetime', edition: 'Wayne Internal · Extreme', name: 'Lifetime', duration: 'Unlimited', price: 500000 },
] as const;

function formatPrice(value: number) {
  return `${new Intl.NumberFormat('en-US').format(value)} VND`;
}

function formatUsdEquivalent(value: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(calculateUsdEquivalentCents(value) / 100);
}

function formatDate(value: string | null) {
  if (!value) return 'Not activated';
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function readableError(code: string | undefined) {
  const messages: Record<string, string> = {
    unauthorized: 'Your session has expired. Please sign in again.',
    license_ineligible: 'This license is not eligible for the reward.',
    already_claimed: 'This account, device, or license has already claimed this link.',
    owner_cannot_claim: 'You cannot claim your own share link.',
    claim_limit_reached: 'This share link has reached its claim limit.',
    bonus_limit_reached: 'This license has reached the 30-day bonus limit.',
    share_unavailable: 'This share link has expired or reached its claim limit.',
    license_inactive: 'This license is inactive, expired, or revoked.',
    license_unavailable: 'No license was found for this account.',
    activation_code_unavailable: 'This activation code has expired or was already used.',
    device_limit: 'This license has reached its device limit.',
    rate_limit_unavailable: 'Activation links are temporarily unavailable. Please contact the admin.',
    rate_limited: 'You are doing that too quickly. Please wait a moment.',
    internal_error: 'A server error occurred. Please try again later.',
  };
  return code ? messages[code] ?? 'The request could not be completed.' : 'Could not connect to the server.';
}

async function apiRequest(
  url: string,
  accessToken: string,
  init?: RequestInit,
): Promise<ApiResult> {
  const response = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers: {
      ...init?.headers,
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const result = await response.json().catch(() => ({})) as ApiResult;
  if (!response.ok) throw new Error(result.error ?? 'internal_error');
  return result;
}

function isInternalPath(value: string | null): value is string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  try {
    return new URL(value, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

export default function UserPortal({ page, code }: { page: PortalPage; code?: string }) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardData>({
    email: null,
    licenses: [],
    orders: [],
    download_url: '/downloads/wayne.exe',
  });
  const [loadingDashboard, setLoadingDashboard] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canResendConfirmation, setCanResendConfirmation] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [activeTab, setActiveTab] = useState<'overview' | 'licenses' | 'purchase' | 'share'>('overview');
  const [payment, setPayment] = useState<PaymentDetails | null>(null);
  const [createdOrder, setCreatedOrder] = useState<PurchaseOrder | null>(null);
  const [launchLicenseId, setLaunchLicenseId] = useState('');
  const [launching, setLaunching] = useState(false);
  const [activationCode, setActivationCode] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [purchaseFilter, setPurchaseFilter] = useState<'all' | 'external' | 'internal' | 'both'>('all');
  const [purchaseSearch, setPurchaseSearch] = useState('');
  const [claimCode, setClaimCode] = useState(code ?? '');
  const [claimLicenseId, setClaimLicenseId] = useState('');
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [publicShare, setPublicShare] = useState<Record<string, unknown> | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (!supabase) {
      setSessionReady(true);
      setError('Supabase Auth is not configured. An admin must set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
      return;
    }

    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) {
        setSession(data.session);
        setSessionReady(true);
      }
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setSessionReady(true);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const errorCode = fragment.get('error_code');
    if (!errorCode) return;

    if (page === 'dashboard') {
      window.location.replace(`/login${window.location.hash}`);
      return;
    }

    setError(errorCode === 'otp_expired'
      ? 'This email link has expired or was already used. Enter your email and resend the verification email.'
      : 'This authentication link is invalid or has expired. Request a new email and try again.');
    if (errorCode === 'otp_expired') setCanResendConfirmation(true);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, [page]);

  useEffect(() => {
    if (page === 'dashboard' && sessionReady && !session) {
      window.location.replace(`/login${window.location.hash}`);
    }
  }, [page, session, sessionReady]);

  useEffect(() => {
    if ((page !== 'dashboard' && page !== 'claim') || !session) return;
    let active = true;
    setLoadingDashboard(true);
    void apiRequest('/api/user/dashboard', session.access_token)
      .then((result) => {
        if (active) setDashboard({
          email: typeof result.email === 'string' ? result.email : null,
          licenses: result.licenses ?? [],
          orders: result.orders ?? [],
          download_url: typeof result.download_url === 'string' ? result.download_url : '/downloads/wayne.exe',
        });
      })
      .catch((requestError: unknown) => {
        if (active) setError(readableError(requestError instanceof Error ? requestError.message : undefined));
      })
      .finally(() => { if (active) setLoadingDashboard(false); });
    return () => { active = false; };
  }, [page, session]);

  useEffect(() => {
    if (page !== 'claim' || !code) return;
    let active = true;
    void fetch(`/api/share/${encodeURIComponent(code)}`)
      .then(async (response) => {
        const result = await response.json() as ApiResult;
        if (!response.ok) throw new Error(result.error ?? 'not_found');
        return result;
      })
      .then((result) => { if (active) setPublicShare(result); })
      .catch(() => { if (active) setError('This link does not exist or has expired.'); });
    return () => { active = false; };
  }, [code, page]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setError('Supabase Auth is not configured.');
      return;
    }
    setLoading(true);
    setError('');
    setNotice('');
    setCanResendConfirmation(false);
    try {
      if (page === 'register') {
        if (password !== confirmPassword) {
          setError('The passwords do not match.');
          return;
        }
        const returnTo = new URLSearchParams(window.location.search).get('returnTo');
        const redirect = isInternalPath(returnTo) ? returnTo : '/dashboard';
        const { data, error: authError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: getAuthRedirectUrl(redirect) },
        });
        if (authError) throw authError;
        if (data.session) {
          window.location.assign(redirect);
          return;
        }
        setCanResendConfirmation(true);
        setNotice('Supabase received your request. Check your email to verify your account, or sign in or reset your password if you already have one.');
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (authError) throw authError;
        const returnTo = new URLSearchParams(window.location.search).get('returnTo');
        window.location.assign(isInternalPath(returnTo) ? returnTo : '/dashboard');
      }
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Could not authenticate your account.');
    } finally {
      setLoading(false);
    }
  }

  async function resendConfirmation() {
    if (!supabase || !email.trim()) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const returnTo = new URLSearchParams(window.location.search).get('returnTo');
      const redirect = isInternalPath(returnTo) ? returnTo : '/dashboard';
      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: getAuthRedirectUrl(redirect) },
      });
      if (resendError) throw resendError;
      setNotice('If your email is not verified, instructions will be sent. Check your spam folder too.');
    } catch (resendError) {
      setError(resendError instanceof Error ? resendError.message : 'Could not resend the verification email.');
    } finally {
      setLoading(false);
    }
  }

  async function resetPassword() {
    if (!supabase) {
      setError('Supabase Auth is not configured.');
      return;
    }
    if (!email.trim()) {
      setError('Enter your email to receive a password reset link.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: getAuthRedirectUrl('/reset-password'),
      });
      if (authError) throw authError;
      setNotice('If the email exists, password reset instructions will be sent to your inbox.');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Could not send the password reset email.');
    } finally {
      setLoading(false);
    }
  }

  async function submitPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setError('Supabase Auth is not configured.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('The passwords do not match.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) throw updateError;
      window.location.assign('/dashboard');
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Could not update your password.');
    } finally {
      setLoading(false);
    }
  }

  async function signOut() {
    if (!supabase) return;
    const { error: authError } = await supabase.auth.signOut();
    if (authError) {
      setError(authError.message);
      return;
    }
    window.location.assign('/');
  }

  async function placeOrder(planCode: string) {
    if (!session) return;
    setLoading(true);
    setError('');
    setNotice('');
    setPayment(null);
    setCreatedOrder(null);
    setSelectedPlan(planCode);
    try {
      const result = await apiRequest('/api/user/orders', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ plan_code: planCode }),
      });
      const order = result.order;
      if (!order) throw new Error('internal_error');
      setCreatedOrder(order);
      setPayment(result.payment ?? null);
      setDashboard((current) => ({
        ...current,
        orders: [order, ...current.orders.filter((existingOrder) => existingOrder.id !== order.id)],
      }));
      setNotice(result.payment
        ? 'Your order has been created. Complete payment using the details below.'
        : 'Your purchase request has been sent to the admin. Contact them on Telegram to pay and activate your license.');
      setActiveTab(result.payment ? 'purchase' : 'licenses');
    } catch (orderError) {
      setError(readableError(orderError instanceof Error ? orderError.message : undefined));
    } finally {
      setLoading(false);
    }
  }

  async function linkLicense() {
    if (!session) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/user/licenses/link', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ key: licenseKeyInput.trim() }),
      });
      setLicenseKeyInput('');
      await refreshDashboard();
      setNotice('License linked to your account.');
    } catch (linkError) {
      const code = linkError instanceof Error ? linkError.message : undefined;
      setError(code === 'license_already_linked'
        ? 'This license is already linked to another account.'
        : code === 'not_found' ? 'License key not found.' : readableError(code));
    } finally {
      setLoading(false);
    }
  }

  async function activateLicenseKey() {
    if (!session) return;
    const key = licenseKeyInput.trim();
    if (!key) return;

    setLoading(true);
    setError('');
    setNotice('');
    setActivationCode('');
    try {
      const linked = await apiRequest('/api/user/licenses/link', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ key }),
      });
      const licenseId = linked.license?.license_id;
      if (typeof licenseId !== 'string') throw new Error('internal_error');

      await refreshDashboard();
      const result = await apiRequest('/api/user/licenses/desktop-code', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ license_id: licenseId }),
      });
      if (typeof result.code !== 'string') throw new Error('internal_error');

      const codeValue = result.code;
      setLicenseKeyInput('');
      setActivationCode(codeValue);
      setNotice('Opening Wayne. The license period starts after the tool accepts this one-time code.');
      window.setTimeout(() => {
        setActivationCode((current) => current === codeValue ? '' : current);
      }, 5 * 60 * 1000);
      window.location.assign(createDesktopActivationUrl(codeValue));
    } catch (activationError) {
      setError(readableError(activationError instanceof Error ? activationError.message : undefined));
    } finally {
      setLoading(false);
    }
  }

  async function refreshDashboard() {
    if (!session) return;
    const result = await apiRequest('/api/user/dashboard', session.access_token);
    setDashboard({
      email: typeof result.email === 'string' ? result.email : null,
      licenses: result.licenses ?? [],
      orders: result.orders ?? [],
      download_url: typeof result.download_url === 'string' ? result.download_url : '/downloads/wayne.exe',
    });
  }

  async function launchTool(licenseId: string) {
    if (!session) return;
    const license = dashboard.licenses.find((entry) => entry.license_id === licenseId);
    if (!license || license.status !== 'active') {
      setError('You can only launch the tool with an active license.');
      return;
    }

    setLaunching(true);
    setError('');
    setNotice('');
    setActivationCode('');
    try {
      const result = await apiRequest('/api/user/licenses/desktop-code', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ license_id: license.license_id }),
      });
      if (typeof result.code !== 'string') throw new Error('internal_error');
      const codeValue = result.code;
      setActivationCode(codeValue);
      setNotice('Opening Wayne External. This one-time code expires in 5 minutes.');
      window.setTimeout(() => {
        setActivationCode((current) => current === codeValue ? '' : current);
      }, 5 * 60 * 1000);
      window.location.assign(createDesktopActivationUrl(codeValue));
    } catch (launchError) {
      setError(readableError(launchError instanceof Error ? launchError.message : undefined));
    } finally {
      setLaunching(false);
    }
  }

  async function createShareLink(licenseId: string) {
    if (!session) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/share/create', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ license_id: licenseId }),
      });
      await refreshDashboard();
      setNotice('Share link created. It is valid for 24 hours and allows up to 10 claims.');
    } catch (shareError) {
      setError(readableError(shareError instanceof Error ? shareError.message : undefined));
    } finally {
      setLoading(false);
    }
  }

  async function claimShare(codeValue = claimCode) {
    if (!session) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/share/reward', session.access_token, {
        method: 'POST',
        body: JSON.stringify({ code: codeValue.trim(), license_id: claimLicenseId }),
      });
      await refreshDashboard();
      setNotice('Three days have been added to the trial license.');
      setActiveTab('licenses');
    } catch (claimError) {
      setError(readableError(claimError instanceof Error ? claimError.message : undefined));
    } finally {
      setLoading(false);
    }
  }

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(''), 1800);
    } catch {
      setError('Could not copy automatically. Select and copy the text manually.');
    }
  }

  if (page === 'dashboard' && (!sessionReady || !session)) {
    return <div className="portal-loading"><span className="portal-spinner" /> Checking your session...</div>;
  }

  if (page === 'login' || page === 'register') {
    const isRegister = page === 'register';
    const returnTo = new URLSearchParams(window.location.search).get('returnTo');
    const loginHref = returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : '/login';
    const registerHref = returnTo ? `/register?returnTo=${encodeURIComponent(returnTo)}` : '/register';
    return (
      <main className="portal-auth-page">
        <a className="portal-back" href="/"><ArrowLeft size={16} /> Wayne External</a>
        <section className="portal-auth-layout">
          <div className="portal-auth-story">
            <div className="portal-label"><span /> WAYNE COMMUNITY</div>
            <h1>{isRegister ? <>Start<br /><em>here.</em></> : <>Welcome<br /><em>back.</em></>}</h1>
            <p>Sign in to manage your Wayne licenses and account.</p>
            <div className="portal-auth-mark"><img src="/wayne-purple-ribbon-logo.png" alt="Wayne External" /></div>
          </div>
          <section className="portal-auth-card">
            <div className="portal-auth-icon"><UserRound size={20} /></div>
            <span className="portal-kicker">{isRegister ? 'CREATE ACCOUNT' : 'WAYNE ACCOUNT'}</span>
            <h2>{isRegister ? 'Create account' : 'Sign in'}</h2>
            <p className="portal-auth-help">
              {isRegister ? 'Create an account with your email. Verify your email before using the dashboard.' : 'Enter your account details to continue.'}
            </p>
            <form onSubmit={(event) => void submitAuth(event)} className="portal-form">
              <label>Email
                <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} placeholder="you@example.com" required />
              </label>
              <label>Password
                <input type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.currentTarget.value)} minLength={8} required />
              </label>
              {isRegister && <label>Confirm password
                <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.currentTarget.value)} minLength={8} required />
              </label>}
              {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
              {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
              <button className="portal-submit" type="submit" disabled={loading || !supabase}>
                {loading ? 'Processing…' : isRegister ? 'Create account' : 'Sign in'} <ArrowRight size={16} />
              </button>
            </form>
            {canResendConfirmation && (
              <button
                className="portal-text-button"
                type="button"
                onClick={() => void resendConfirmation()}
                disabled={loading || !email.trim()}
              >
                {loading ? 'Sending…' : 'Resend verification email'}
              </button>
            )}
            {!isRegister && <button className="portal-text-button" type="button" onClick={() => void resetPassword()} disabled={loading}>Forgot password?</button>}
            <div className="portal-auth-switch">
              {isRegister ? 'Already have an account?' : 'New to Wayne?'}{' '}
              <a href={isRegister ? loginHref : registerHref}>{isRegister ? 'Sign in' : 'Create account'}</a>
            </div>
            <div className="portal-secure-note"><ShieldCheck size={14} /> Verify your email to access your account.</div>
          </section>
        </section>
      </main>
    );
  }

  if (page === 'reset-password') {
    return (
      <main className="portal-auth-page">
        <a className="portal-back" href="/"><ArrowLeft size={16} /> Wayne External</a>
        <section className="portal-reset-card">
          <div className="portal-auth-icon"><ShieldCheck size={20} /></div>
          <span className="portal-kicker">ACCOUNT RECOVERY</span>
          <h1>Set a new password</h1>
          <p>Choose a new password for your Wayne account.</p>
          <form onSubmit={(event) => void submitPasswordReset(event)} className="portal-form">
            <label>New password
              <input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.currentTarget.value)} minLength={8} required />
            </label>
            <label>Confirm password
              <input type="password" autoComplete="new-password" value={confirmNewPassword} onChange={(event) => setConfirmNewPassword(event.currentTarget.value)} minLength={8} required />
            </label>
            {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
            <button className="portal-submit" type="submit" disabled={loading || !supabase}>{loading ? 'Saving…' : 'Update password'} <ArrowRight size={16} /></button>
          </form>
        </section>
      </main>
    );
  }

  if (page === 'claim') {
    const returnPath = `/share/${encodeURIComponent(code ?? '')}`;
    const active = publicShare?.active === true;
    return (
      <main className="portal-claim-page">
        <a className="portal-back" href="/"><ArrowLeft size={16} /> Wayne External</a>
        <section className="portal-claim-card">
          <div className="portal-auth-icon"><Share2 size={20} /></div>
          <div className="portal-label"><span /> SHARE REWARD</div>
          <h1>Get <em>3 extra days.</em></h1>
          {publicShare ? (
            active ? <p>This link is valid until {formatDate(String(publicShare.expires_at))}. Sign in and select an active trial to claim the reward.</p>
              : <p>This link has expired or reached its claim limit.</p>
          ) : <p>Checking share link…</p>}
          {active && session ? (
            <div className="portal-form">
              <label>Active trial license
                <select value={claimLicenseId} onChange={(event) => setClaimLicenseId(event.currentTarget.value)}>
                  <option value="">Select a license</option>
                  {dashboard.licenses.filter((license) => license.plan === 'trial' && license.status === 'active').map((license) => (
                    <option key={license.license_id} value={license.license_id}>{license.key} · {license.remaining_seconds ? `${Math.floor(license.remaining_seconds / 86400)} days left` : 'active'}</option>
                  ))}
                </select>
              </label>
              {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
              {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
              <button className="portal-submit" type="button" onClick={() => void claimShare()} disabled={loading || !claimLicenseId}>
                {loading ? 'Claiming…' : 'Claim 3 days'} <ArrowRight size={16} />
              </button>
            </div>
          ) : active && !session ? (
            <a className="portal-submit portal-submit-link" href={`/login?returnTo=${encodeURIComponent(returnPath)}`}>
              Sign in to claim your reward <ArrowRight size={16} />
            </a>
          ) : null}
          <a className="portal-back-link" href="/">Back to home</a>
        </section>
      </main>
    );
  }

  const activeLicenses = dashboard.licenses.filter((license) => license.status === 'active').length;
  const activeLicenseList = dashboard.licenses.filter((license) => license.status === 'active');
  const selectedLaunchLicense = activeLicenseList.find((license) => license.license_id === launchLicenseId)
    ?? activeLicenseList[0];
  const trialLicenses = dashboard.licenses.filter((license) => license.plan === 'trial' && license.status === 'active');
  const contactOrder = createdOrder ?? dashboard.orders.find((order) => order.status === 'pending') ?? null;
  const visiblePlans = plans.filter((plan) => {
    const editionMatch = purchaseFilter === 'all'
      || (purchaseFilter === 'internal' && plan.code.startsWith('internal_'))
      || (purchaseFilter === 'external' && !plan.code.startsWith('internal_') && plan.code !== 'universal_hour')
      || (purchaseFilter === 'both' && plan.code === 'universal_hour');
    const searchMatch = `${plan.edition} ${plan.name} ${plan.duration}`.toLowerCase().includes(purchaseSearch.trim().toLowerCase());
    return editionMatch && searchMatch;
  });

  return (
    <main className={`portal-dashboard${activeTab === 'purchase' ? ' portal-store-dashboard' : ''}`}>
      <aside className="portal-sidebar">
        <a className="portal-brand" href="/">
          <span><img src="/wayne-purple-ribbon-logo.png" alt="" /></span>
          WAYNE<span className="portal-brand-light">EXTERNAL</span>
        </a>
        <div className="portal-sidebar-label">ACCOUNT</div>
        <nav className="portal-nav" aria-label="User dashboard">
          <button className={activeTab === 'overview' ? 'active' : ''} onClick={() => setActiveTab('overview')}><Sparkles size={17} /> Overview</button>
          <button className={activeTab === 'licenses' ? 'active' : ''} onClick={() => setActiveTab('licenses')}><KeyRound size={17} /> My licenses</button>
          <button className={activeTab === 'purchase' ? 'active' : ''} onClick={() => setActiveTab('purchase')}><CreditCard size={17} /> Buy a license</button>
          <button className={activeTab === 'share' ? 'active' : ''} onClick={() => setActiveTab('share')}><Share2 size={17} /> Share rewards</button>
        </nav>
        <div className="portal-tool-actions">
          <a className="portal-tool-button portal-tool-download" href={dashboard.download_url} download>
            <Download size={15} /> Download Tool
          </a>
          {activeLicenseList.length > 1 && (
            <label className="portal-launch-license">
              <span>License to launch</span>
              <select
                value={selectedLaunchLicense?.license_id ?? ''}
                onChange={(event) => setLaunchLicenseId(event.currentTarget.value)}
              >
                {activeLicenseList.map((license) => (
                  <option key={license.license_id} value={license.license_id}>
                    {license.plan === 'lifetime' ? 'Lifetime' : license.plan} · {license.key}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="portal-tool-button portal-tool-launch"
            onClick={() => void launchTool(selectedLaunchLicense?.license_id ?? '')}
            disabled={launching || !selectedLaunchLicense}
            title={!selectedLaunchLicense ? 'An active license is required' : undefined}
          >
            <Play size={15} /> {launching ? 'Launching…' : 'Launch tool'}
          </button>
          {!selectedLaunchLicense && <small className="portal-tool-help">An active license is required to launch the tool.</small>}
        </div>
        <div className="portal-sidebar-bottom">
          <div className="portal-user-mini"><span className="portal-avatar"><UserRound size={17} /></span><span>{dashboard.email ?? session?.user.email}</span></div>
          <button className="portal-signout" onClick={() => void signOut()}><LogOut size={15} /> Sign out</button>
        </div>
      </aside>

      <section className="portal-main">
        <header className="portal-topbar">
          <div><span>WAYNE</span><i>/</i><strong>{activeTab === 'overview' ? 'Overview' : activeTab === 'licenses' ? 'My licenses' : activeTab === 'purchase' ? 'Buy a license' : 'Share rewards'}</strong></div>
          <span className="portal-session"><span /> Secure session</span>
        </header>
        <div className="portal-content">
          {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
          {activationCode && (
            <section className="portal-launch-fallback" role="status">
              <div>
                <span className="portal-kicker">WAYNE EXTERNAL · WINDOWS</span>
                <h2>Did the tool fail to open?</h2>
                <p>This one-time code expires in 5 minutes. If you are on another device, open this dashboard on your Windows PC and repeat the activation.</p>
              </div>
              <code>{activationCode}</code>
              <button onClick={() => void copyText(activationCode, 'activation-code')}>
                {copied === 'activation-code' ? <Check size={14} /> : <KeyRound size={14} />}
                {copied === 'activation-code' ? 'Code copied' : 'Copy code'}
              </button>
            </section>
          )}
          {loadingDashboard ? <div className="portal-loading"><span className="portal-spinner" /> Loading dashboard…</div> : null}

          {activeTab === 'overview' && <>
            <div className="portal-heading">
              <div><div className="portal-label"><span /> YOUR ACCOUNT</div><h1>Welcome back.</h1><p>Manage your Wayne licenses and purchases here.</p></div>
              <button className="portal-outline-button" onClick={() => void refreshDashboard()}><ArrowDownLeft size={15} /> Refresh</button>
            </div>
            <div className="portal-stat-grid">
              <article><span>ACTIVE LICENSES</span><strong>{activeLicenses}</strong><small>In your account</small></article>
              <article><span>TOTAL LICENSES</span><strong>{dashboard.licenses.length}</strong><small>Trials and purchased licenses</small></article>
              <article><span>PENDING ORDERS</span><strong>{dashboard.orders.filter((order) => order.status === 'pending').length}</strong><small>Manual bank transfer</small></article>
            </div>
            <div className="portal-section-heading"><div><span className="portal-kicker">RECENT</span><h2>Your licenses</h2></div><button className="portal-inline-link" onClick={() => setActiveTab('licenses')}>View all <ArrowRight size={14} /></button></div>
            <div className="portal-license-list">
              {dashboard.licenses.slice(0, 3).map((license) => <LicenseCard key={license.license_id} license={license} />)}
              {!dashboard.licenses.length && <EmptyState icon={<KeyRound size={20} />} title="No licenses yet" description="Your trial and purchased licenses will appear here." action="Browse plans" onClick={() => setActiveTab('purchase')} />}
            </div>
            <div className="portal-share-banner">
              <div className="portal-share-icon"><Share2 size={19} /></div>
              <div><strong>Invite friends, earn 3 extra days</strong><span>Share your link. Each license can claim a reward only once per link.</span></div>
              <button onClick={() => setActiveTab('share')}>Create a link <ArrowRight size={14} /></button>
            </div>
          </>}

          {activeTab === 'licenses' && <>
            <div className="portal-heading"><div><div className="portal-label"><span /> YOUR LICENSES</div><h1>My licenses</h1><p>License status and expiry are verified by the server.</p></div></div>
            <div className="portal-license-list">
              {dashboard.licenses.map((license) => <LicenseCard key={license.license_id} license={license} />)}
              {!dashboard.licenses.length && <EmptyState icon={<KeyRound size={20} />} title="No licenses yet" description="Choose a plan or activate a trial using the Wayne app." action="Browse plans" onClick={() => setActiveTab('purchase')} />}
            </div>
            <section className="portal-contact-card">
              <div>
                <span className="portal-kicker">PAYMENT & ACTIVATION</span>
                <h2>Contact the admin to complete your order</h2>
                <p>
                  {contactOrder
                    ? <>Send order reference <code>{contactOrder.transfer_reference}</code> to the admin to confirm payment and activate your license.</>
                    : 'Choose a plan, then send the order reference to the admin to confirm payment and activate your license.'}
                </p>
              </div>
              <a href={adminTelegramUrl} target="_blank" rel="noopener noreferrer">
                Contact the admin on Telegram <ArrowRight size={14} />
              </a>
            </section>
            <section className="portal-link-license">
              <div><span className="portal-kicker">ALREADY HAVE A KEY?</span><strong>Activate a key in Wayne</strong><p>Paste a key to link it to your account and open Wayne on this computer. The timer starts when Wayne accepts the code.</p></div>
              <div>
                <input value={licenseKeyInput} onChange={(event) => setLicenseKeyInput(event.currentTarget.value)} placeholder="Paste license key" aria-label="License key to activate" />
                <button onClick={() => void activateLicenseKey()} disabled={loading || !licenseKeyInput.trim()}>{loading ? 'Preparing…' : 'Activate key'} <Play size={14} /></button>
                <button className="portal-link-only-button" onClick={() => void linkLicense()} disabled={loading || !licenseKeyInput.trim()}>Link only</button>
              </div>
            </section>
            <div className="portal-section-heading"><div><span className="portal-kicker">HISTORY</span><h2>Purchase orders</h2></div></div>
            <OrderList orders={dashboard.orders} />
          </>}

          {activeTab === 'purchase' && <div className="portal-store-view">
            <div className="portal-store-heading">
              <div>
                <span className="portal-store-breadcrumb">STORE / LICENSES</span>
                <h1>Our licenses</h1>
                <p>{visiblePlans.length} plans available</p>
              </div>
              <div className="portal-store-edition">
                <span className={purchaseFilter === 'external' ? 'active' : ''}>External</span>
                <span className={purchaseFilter === 'internal' ? 'active' : ''}>Internal</span>
              </div>
            </div>

            <div className="portal-store-toolbar">
              <div className="portal-store-filters" aria-label="License edition filters">
                {([
                  ['all', 'All licenses'],
                  ['external', 'Wayne External'],
                  ['internal', 'Wayne Internal'],
                  ['both', 'Both editions'],
                ] as const).map(([value, label]) => (
                  <button key={value} className={purchaseFilter === value ? 'active' : ''} onClick={() => setPurchaseFilter(value)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="portal-store-search-row">
                <label className="portal-store-search">
                  <Search size={15} />
                  <input value={purchaseSearch} onChange={(event) => setPurchaseSearch(event.currentTarget.value)} placeholder="Search licenses…" />
                </label>
                <button className="portal-store-filter-button" type="button"><Filter size={15} /> Filters</button>
                <button className="portal-store-layout-button" type="button" aria-label="Grid view"><LayoutGrid size={16} /></button>
              </div>
            </div>

            <div className="portal-store-count">Showing <strong>{visiblePlans.length}</strong> licenses</div>
            <div className="portal-store-grid">
              {visiblePlans.map((plan) => {
                const isInternal = plan.code.startsWith('internal_');
                const isUniversal = plan.code === 'universal_hour';
                return (
                  <article className={`portal-store-card${'featured' in plan && plan.featured ? ' featured' : ''}${isUniversal ? ' universal' : ''}`} key={plan.code}>
                    {'featured' in plan && plan.featured && <span className="portal-store-badge">Popular</span>}
                    {isUniversal && <span className="portal-store-badge universal-badge">ONE-TIME</span>}
                    <div className={`portal-store-artwork ${isUniversal ? 'universal' : isInternal ? 'internal' : 'external'}`}>
                      <div className="portal-store-art-grid" />
                      <div className="portal-store-art-logo"><img src="/wayne-purple-ribbon-logo.png" alt="" /></div>
                      <div className="portal-store-art-label">
                        <span>{isUniversal ? 'EXTERNAL + INTERNAL' : isInternal ? 'INTERNAL · EXTREME' : 'EXTERNAL'}</span>
                        <strong>WAYNE</strong>
                      </div>
                    </div>
                    <div className="portal-store-card-body">
                      <span className="portal-store-edition-name">{plan.edition}</span>
                      <h2>{plan.name}</h2>
                      <p>{plan.duration}</p>
                      {'description' in plan && <p className="portal-store-description">{plan.description}</p>}
                      <div className="portal-store-price">
                        <strong>{formatPrice(plan.price)}</strong>
                        <span title="USD equivalent">{formatUsdEquivalent(plan.price)}</span>
                      </div>
                      <button onClick={() => void placeOrder(plan.code)} disabled={loading}>
                        {loading && selectedPlan === plan.code ? 'Creating order…' : 'Choose plan'} <ArrowRight size={14} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            {!visiblePlans.length && <div className="portal-store-empty">No licenses match your search.</div>}
            <p className="portal-pricing-note">USD figures use the prize-pool conversion formula. Bank transfers must match the VND amount.</p>
            {payment && <section className="portal-payment-card">
              <div className="portal-payment-heading"><span className="portal-payment-icon"><CreditCard size={18} /></span><div><span className="portal-kicker">BANK TRANSFER</span><h2>Payment details</h2></div></div>
              <p>Send the exact amount and keep the transfer reference unchanged so the admin can match your payment.</p>
              <dl>
                <div><dt>Bank</dt><dd>{payment.bank_name}</dd></div>
                <div><dt>Account name</dt><dd>{payment.account_name}</dd></div>
                <div><dt>Account number</dt><dd>{payment.account_number} <button aria-label="Copy account number" onClick={() => void copyText(payment.account_number, 'account')}>{copied === 'account' ? <Check size={14} /> : <Copy size={14} />}</button></dd></div>
                <div><dt>Transfer reference</dt><dd>{payment.transfer_note} <button aria-label="Copy transfer reference" onClick={() => void copyText(payment.transfer_note, 'reference')}>{copied === 'reference' ? <Check size={14} /> : <Copy size={14} />}</button></dd></div>
              </dl>
              <span className="portal-payment-footnote"><Clock3 size={14} /> Your order will be pending until payment is confirmed.</span>
              <a className="portal-contact-link" href={adminTelegramUrl} target="_blank" rel="noopener noreferrer">
                Need help? Contact the admin on Telegram <ArrowRight size={14} />
              </a>
            </section>}
            <div className="portal-section-heading"><div><span className="portal-kicker">YOUR ORDERS</span><h2>Purchase history</h2></div></div>
            <OrderList orders={dashboard.orders} />
          </div>}

          {activeTab === 'share' && <>
            <div className="portal-heading"><div><div className="portal-label"><span /> SHARE REWARDS</div><h1>Share the bonus.</h1><p>You and your friends can earn up to 3 extra days for an active trial.</p></div></div>
            <section className="portal-share-intro">
              <div className="portal-share-icon"><Sparkles size={20} /></div>
              <div><strong>Earn 3 free days</strong><p>Links are valid for 24 hours and allow up to 10 claims. A device or license cannot claim the same link twice. Each license can earn up to 30 bonus days.</p></div>
            </section>
            <div className="portal-section-heading"><div><span className="portal-kicker">YOUR LINKS</span><h2>Create a share link</h2></div></div>
            <div className="portal-share-list">
              {dashboard.licenses.filter((license) => license.status === 'active').map((license) => (
                <article className="portal-share-row" key={license.license_id}>
                  <div className="portal-share-row-key"><span className="portal-status-dot" /><div><strong>{license.plan === 'trial' ? 'Trial license' : `${license.plan} license`}</strong><small>{license.key.slice(0, 12)}… · {Math.floor(license.share_bonus_hours / 24)}/30 bonus days used</small></div></div>
                  {license.share_link ? (
                    <div className="portal-share-existing">
                      <span>{license.share_link.claim_count}/{license.share_link.max_claims} claims</span>
                      <button onClick={() => void copyText(`${window.location.origin}/share/${license.share_link?.code}`, license.license_id)}>{copied === license.license_id ? <Check size={14} /> : <Copy size={14} />} Copy link</button>
                    </div>
                  ) : <button className="portal-small-button" onClick={() => void createShareLink(license.license_id)} disabled={loading}><Plus size={14} /> Create link</button>}
                </article>
              ))}
              {!dashboard.licenses.some((license) => license.status === 'active') && <EmptyState icon={<Share2 size={20} />} title="No active licenses" description="An active license is required to create a share link." action="View licenses" onClick={() => setActiveTab('licenses')} />}
            </div>
            <div className="portal-section-heading"><div><span className="portal-kicker">CLAIM A REWARD</span><h2>Use a friend’s link</h2></div></div>
            <div className="portal-claim-form">
              <label>Share code or link
                <input value={claimCode} onChange={(event) => setClaimCode(event.currentTarget.value)} placeholder="Paste a share link or code" />
              </label>
              <label>Active trial license
                <select value={claimLicenseId} onChange={(event) => setClaimLicenseId(event.currentTarget.value)}>
                  <option value="">Select a trial license</option>
                  {trialLicenses.map((license) => <option key={license.license_id} value={license.license_id}>{license.key}</option>)}
                </select>
              </label>
              <button className="portal-submit" onClick={() => {
                const match = claimCode.match(/(?:\/share\/)?([A-Za-z0-9_-]{20,128})\/?$/);
                if (!match) {
                  setError('The share code or link is invalid.');
                  return;
                }
                setClaimCode(match[1]);
                void claimShare(match[1]);
              }} disabled={loading || !claimLicenseId}><BadgeCheck size={15} /> Claim 3 extra days</button>
            </div>
          </>}
        </div>
      </section>
    </main>
  );
}

function LicenseCard({ license }: {
  license: CustomerLicense;
}) {
  const statusText: Record<LicenseStatus, string> = {
    active: 'Active',
    expired: 'Expired',
    revoked: 'Revoked',
    unactivated: 'Not activated',
  };
  return (
    <article className="portal-license-card">
      <div className="portal-license-icon"><KeyRound size={18} /></div>
      <div className="portal-license-info">
        <div className="portal-license-title"><strong>{license.edition === 'both' ? 'Wayne Universal · 1 hour' : license.plan === 'trial' ? 'Trial' : license.plan === 'lifetime' ? 'Lifetime' : `${license.plan} plan`}</strong><span className={`portal-license-status status-${license.status}`}>{statusText[license.status]}</span></div>
        <code>{license.key}</code>
        <div className="portal-license-meta">
          <span><Clock3 size={13} /> {license.plan === 'lifetime' ? 'Unlimited' : license.status === 'unactivated' ? license.edition === 'both' ? '1 hour starts on activation' : 'Starts on activation' : `Expires ${formatDate(license.expires_at)}`}</span>
          {license.edition === 'both' && <span>External + Internal · Extreme</span>}
          {license.share_bonus_hours > 0 && <span><Share2 size={13} /> +{license.share_bonus_hours / 24} share days</span>}
        </div>
      </div>
    </article>
  );
}

function OrderList({ orders }: { orders: PurchaseOrder[] }) {
  if (!orders.length) return <div className="portal-empty-row">No purchase orders yet.</div>;
  const statusLabel = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
  return (
    <div className="portal-order-list">
      {orders.map((order) => <article key={order.id}>
        <div><strong>{plans.find((plan) => plan.code === order.plan_code)?.name ?? order.plan_code}</strong><small>{order.transfer_reference} · {formatDate(order.created_at)}</small></div>
        <strong>{formatPrice(order.price_vnd)}</strong>
        <span className={`portal-order-status order-${order.status}`}>{statusLabel[order.status]}</span>
        {order.license_key && <code>{order.license_key.slice(0, 12)}…</code>}
      </article>)}
    </div>
  );
}

function EmptyState({ icon, title, description, action, onClick }: {
  icon: ReactNode;
  title: string;
  description: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <div className="portal-empty">
      <span>{icon}</span><strong>{title}</strong><p>{description}</p>
      <button onClick={onClick}>{action} <ArrowRight size={14} /></button>
    </div>
  );
}
