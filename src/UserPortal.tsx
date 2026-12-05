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
  KeyRound,
  LogOut,
  Plus,
  Play,
  Share2,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import { supabase } from './lib/supabase';
import { createDesktopActivationUrl } from './lib/desktop';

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
  download_url?: string;
  licenses?: CustomerLicense[];
  orders?: PurchaseOrder[];
  order?: PurchaseOrder;
  payment?: PaymentDetails | null;
};

const adminTelegramUrl = 'https://t.me/+enKquWNQbLI1ZDE1';

const plans = [
  { code: 'day', name: '1 ngày', duration: '24 giờ', price: 5000 },
  { code: 'month', name: '1 tháng', duration: '30 ngày', price: 60000 },
  { code: 'three_months', name: '3 tháng', duration: '90 ngày', price: 120000, featured: true },
  { code: 'lifetime', name: 'Lifetime', duration: 'Không giới hạn', price: 250000 },
] as const;

function formatPrice(value: number) {
  return new Intl.NumberFormat('vi-VN').format(value) + 'đ';
}

function formatDate(value: string | null) {
  if (!value) return 'Chưa kích hoạt';
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function readableError(code: string | undefined) {
  const messages: Record<string, string> = {
    unauthorized: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
    license_ineligible: 'License này chưa đủ điều kiện nhận thưởng.',
    already_claimed: 'Tài khoản, thiết bị hoặc license này đã nhận thưởng từ link.',
    owner_cannot_claim: 'Bạn không thể tự nhận thưởng từ link của mình.',
    claim_limit_reached: 'Link đã đủ số lượt nhận thưởng.',
    bonus_limit_reached: 'License đã đạt giới hạn thưởng tối đa 30 ngày.',
    share_unavailable: 'Link đã hết hạn hoặc không còn lượt nhận.',
    license_inactive: 'License không hoạt động, đã hết hạn hoặc đã bị thu hồi.',
    license_unavailable: 'Không tìm thấy license thuộc tài khoản này.',
    activation_code_unavailable: 'Mã kích hoạt đã hết hạn hoặc đã được sử dụng.',
    device_limit: 'License đã đạt giới hạn số thiết bị.',
    rate_limit_unavailable: 'Tạm thời chưa thể tạo link kích hoạt. Vui lòng liên hệ admin.',
    rate_limited: 'Bạn thao tác quá nhanh. Vui lòng chờ một chút.',
    internal_error: 'Đã có lỗi máy chủ. Vui lòng thử lại sau.',
  };
  return code ? messages[code] ?? 'Không thể hoàn tất yêu cầu.' : 'Không thể kết nối tới máy chủ.';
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
  const [claimCode, setClaimCode] = useState(code ?? '');
  const [claimLicenseId, setClaimLicenseId] = useState('');
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [publicShare, setPublicShare] = useState<Record<string, unknown> | null>(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (!supabase) {
      setSessionReady(true);
      setError('Thiếu cấu hình Supabase Auth. Admin cần cấu hình VITE_SUPABASE_URL và VITE_SUPABASE_ANON_KEY.');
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
    if (page === 'dashboard' && sessionReady && !session) {
      window.location.replace('/login');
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
      .catch(() => { if (active) setError('Link không tồn tại hoặc đã hết hạn.'); });
    return () => { active = false; };
  }, [code, page]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setError('Supabase Auth chưa được cấu hình.');
      return;
    }
    setLoading(true);
    setError('');
    setNotice('');
    setCanResendConfirmation(false);
    try {
      if (page === 'register') {
        if (password !== confirmPassword) {
          setError('Mật khẩu xác nhận chưa khớp.');
          return;
        }
        const returnTo = new URLSearchParams(window.location.search).get('returnTo');
        const redirect = isInternalPath(returnTo) ? returnTo : '/dashboard';
        const { data, error: authError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: `${window.location.origin}${redirect}` },
        });
        if (authError) throw authError;
        if (data.session) {
          window.location.assign(redirect);
          return;
        }
        setCanResendConfirmation(true);
        setNotice('Supabase đã nhận yêu cầu. Nếu email chưa xác minh, thư sẽ được gửi; nếu đã có tài khoản, hãy đăng nhập hoặc đặt lại mật khẩu.');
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
      setError(authError instanceof Error ? authError.message : 'Không thể xác thực tài khoản.');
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
        options: { emailRedirectTo: `${window.location.origin}${redirect}` },
      });
      if (resendError) throw resendError;
      setNotice('Nếu email chưa xác minh, hướng dẫn xác minh sẽ được gửi. Hãy kiểm tra cả thư mục Spam.');
    } catch (resendError) {
      setError(resendError instanceof Error ? resendError.message : 'Không thể gửi lại email xác minh.');
    } finally {
      setLoading(false);
    }
  }

  async function resetPassword() {
    if (!supabase) {
      setError('Supabase Auth chưa được cấu hình.');
      return;
    }
    if (!email.trim()) {
      setError('Nhập email để nhận liên kết đặt lại mật khẩu.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (authError) throw authError;
      setNotice('Nếu email tồn tại, hướng dẫn đặt lại mật khẩu sẽ được gửi tới hộp thư.');
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : 'Không thể gửi email đặt lại mật khẩu.');
    } finally {
      setLoading(false);
    }
  }

  async function submitPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setError('Supabase Auth chưa được cấu hình.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Mật khẩu xác nhận chưa khớp.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) throw updateError;
      window.location.assign('/dashboard');
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Không thể cập nhật mật khẩu.');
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
        ? 'Đơn mua đã được tạo. Hoàn tất thanh toán theo thông tin bên dưới.'
        : 'Đã gửi yêu cầu mua key cho admin. Liên hệ qua Telegram để thanh toán và kích hoạt.');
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
      setNotice('Đã liên kết license vào tài khoản.');
    } catch (linkError) {
      const code = linkError instanceof Error ? linkError.message : undefined;
      setError(code === 'license_already_linked'
        ? 'License này đã được liên kết với một tài khoản khác.'
        : code === 'not_found' ? 'Không tìm thấy license key.' : readableError(code));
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
      setError('Chỉ có thể khởi động tool với license đang hoạt động.');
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
      setNotice('Đang mở Wayne External. Mã chỉ dùng một lần và hết hạn sau 5 phút.');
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
      setNotice('Đã tạo link chia sẻ. Link có hiệu lực 24 giờ, tối đa 10 lượt nhận.');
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
      setNotice('Đã cộng thêm 3 ngày vào license trial.');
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
      setError('Không thể sao chép tự động. Hãy chọn và sao chép nội dung thủ công.');
    }
  }

  if (page === 'dashboard' && (!sessionReady || !session)) {
    return <div className="portal-loading"><span className="portal-spinner" /> Đang kiểm tra phiên...</div>;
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
            <h1>{isRegister ? <>Bắt đầu từ<br /><em>đây.</em></> : <>Chào mừng<br /><em>trở lại.</em></>}</h1>
            <p>Đăng nhập để quản lý license và tài khoản Wayne của bạn.</p>
            <div className="portal-auth-mark"><img src="/wayne-purple-ribbon-logo.png" alt="Wayne External" /></div>
          </div>
          <section className="portal-auth-card">
            <div className="portal-auth-icon"><UserRound size={20} /></div>
            <span className="portal-kicker">{isRegister ? 'TẠO TÀI KHOẢN' : 'TÀI KHOẢN WAYNE'}</span>
            <h2>{isRegister ? 'Đăng ký' : 'Đăng nhập'}</h2>
            <p className="portal-auth-help">
              {isRegister ? 'Tạo tài khoản bằng email của bạn. Cần xác minh email trước khi sử dụng dashboard.' : 'Nhập thông tin tài khoản để tiếp tục.'}
            </p>
            <form onSubmit={(event) => void submitAuth(event)} className="portal-form">
              <label>Email
                <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} placeholder="you@example.com" required />
              </label>
              <label>Mật khẩu
                <input type="password" autoComplete={isRegister ? 'new-password' : 'current-password'} value={password} onChange={(event) => setPassword(event.currentTarget.value)} minLength={8} required />
              </label>
              {isRegister && <label>Xác nhận mật khẩu
                <input type="password" autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.currentTarget.value)} minLength={8} required />
              </label>}
              {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
              {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
              <button className="portal-submit" type="submit" disabled={loading || !supabase}>
                {loading ? 'Đang xử lý…' : isRegister ? 'Tạo tài khoản' : 'Đăng nhập'} <ArrowRight size={16} />
              </button>
            </form>
            {isRegister && canResendConfirmation && (
              <button
                className="portal-text-button"
                type="button"
                onClick={() => void resendConfirmation()}
                disabled={loading || !email.trim()}
              >
                {loading ? 'Đang gửi…' : 'Gửi lại email xác minh'}
              </button>
            )}
            {!isRegister && <button className="portal-text-button" type="button" onClick={() => void resetPassword()} disabled={loading}>Quên mật khẩu?</button>}
            <div className="portal-auth-switch">
              {isRegister ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
              <a href={isRegister ? loginHref : registerHref}>{isRegister ? 'Đăng nhập' : 'Đăng ký'}</a>
            </div>
            <div className="portal-secure-note"><ShieldCheck size={14} /> Email cần được xác minh để truy cập tài khoản.</div>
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
          <span className="portal-kicker">KHÔI PHỤC TÀI KHOẢN</span>
          <h1>Đặt mật khẩu mới</h1>
          <p>Chọn mật khẩu mới cho tài khoản Wayne của bạn.</p>
          <form onSubmit={(event) => void submitPasswordReset(event)} className="portal-form">
            <label>Mật khẩu mới
              <input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.currentTarget.value)} minLength={8} required />
            </label>
            <label>Xác nhận mật khẩu
              <input type="password" autoComplete="new-password" value={confirmNewPassword} onChange={(event) => setConfirmNewPassword(event.currentTarget.value)} minLength={8} required />
            </label>
            {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
            <button className="portal-submit" type="submit" disabled={loading || !supabase}>{loading ? 'Đang lưu…' : 'Cập nhật mật khẩu'} <ArrowRight size={16} /></button>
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
          <h1>Nhận thêm <em>3 ngày.</em></h1>
          {publicShare ? (
            active ? <p>Link còn hiệu lực đến {formatDate(String(publicShare.expires_at))}. Đăng nhập và chọn trial đang hoạt động để nhận thưởng.</p>
              : <p>Link đã hết hạn hoặc đã hết lượt nhận.</p>
          ) : <p>Đang kiểm tra link chia sẻ…</p>}
          {active && session ? (
            <div className="portal-form">
              <label>License trial đang hoạt động
                <select value={claimLicenseId} onChange={(event) => setClaimLicenseId(event.currentTarget.value)}>
                  <option value="">Chọn license</option>
                  {dashboard.licenses.filter((license) => license.plan === 'trial' && license.status === 'active').map((license) => (
                    <option key={license.license_id} value={license.license_id}>{license.key} · còn {license.remaining_seconds ? `${Math.floor(license.remaining_seconds / 86400)} ngày` : 'đang hoạt động'}</option>
                  ))}
                </select>
              </label>
              {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
              {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
              <button className="portal-submit" type="button" onClick={() => void claimShare()} disabled={loading || !claimLicenseId}>
                {loading ? 'Đang nhận thưởng…' : 'Nhận 3 ngày'} <ArrowRight size={16} />
              </button>
            </div>
          ) : active && !session ? (
            <a className="portal-submit portal-submit-link" href={`/login?returnTo=${encodeURIComponent(returnPath)}`}>
              Đăng nhập để nhận thưởng <ArrowRight size={16} />
            </a>
          ) : null}
          <a className="portal-back-link" href="/">Quay về trang chủ</a>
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
  return (
    <main className="portal-dashboard">
      <aside className="portal-sidebar">
        <a className="portal-brand" href="/">
          <span><img src="/wayne-purple-ribbon-logo.png" alt="" /></span>
          WAYNE<span className="portal-brand-light">EXTERNAL</span>
        </a>
        <div className="portal-sidebar-label">TÀI KHOẢN</div>
        <nav className="portal-nav" aria-label="User dashboard">
          <button className={activeTab === 'overview' ? 'active' : ''} onClick={() => setActiveTab('overview')}><Sparkles size={17} /> Tổng quan</button>
          <button className={activeTab === 'licenses' ? 'active' : ''} onClick={() => setActiveTab('licenses')}><KeyRound size={17} /> License của tôi</button>
          <button className={activeTab === 'purchase' ? 'active' : ''} onClick={() => setActiveTab('purchase')}><CreditCard size={17} /> Mua thêm key</button>
          <button className={activeTab === 'share' ? 'active' : ''} onClick={() => setActiveTab('share')}><Share2 size={17} /> Share nhận thưởng</button>
        </nav>
        <div className="portal-tool-actions">
          <a className="portal-tool-button portal-tool-download" href={dashboard.download_url} download>
            <Download size={15} /> Download Tool
          </a>
          {activeLicenseList.length > 1 && (
            <label className="portal-launch-license">
              <span>License để khởi động</span>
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
            title={!selectedLaunchLicense ? 'Cần license đang hoạt động' : undefined}
          >
            <Play size={15} /> {launching ? 'Đang mở…' : 'Launch / Khởi động Tool'}
          </button>
          {!selectedLaunchLicense && <small className="portal-tool-help">Cần license đang hoạt động để khởi động.</small>}
        </div>
        <div className="portal-sidebar-bottom">
          <div className="portal-user-mini"><span className="portal-avatar"><UserRound size={17} /></span><span>{dashboard.email ?? session?.user.email}</span></div>
          <button className="portal-signout" onClick={() => void signOut()}><LogOut size={15} /> Đăng xuất</button>
        </div>
      </aside>

      <section className="portal-main">
        <header className="portal-topbar">
          <div><span>WAYNE</span><i>/</i><strong>{activeTab === 'overview' ? 'Tổng quan' : activeTab === 'licenses' ? 'License của tôi' : activeTab === 'purchase' ? 'Mua thêm key' : 'Share reward'}</strong></div>
          <span className="portal-session"><span /> Phiên bảo mật</span>
        </header>
        <div className="portal-content">
          {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
          {activationCode && (
            <section className="portal-launch-fallback" role="status">
              <div>
                <span className="portal-kicker">WAYNE EXTERNAL · WINDOWS</span>
                <h2>Tool chưa mở?</h2>
                <p>Nếu bạn đang dùng điện thoại, mở dashboard này trên máy Windows rồi nhấn Launch Tool. Mã hiện tại chỉ dùng một lần và hết hạn sau 5 phút.</p>
              </div>
              <code>{activationCode}</code>
              <button onClick={() => void copyText(activationCode, 'activation-code')}>
                {copied === 'activation-code' ? <Check size={14} /> : <KeyRound size={14} />}
                {copied === 'activation-code' ? 'Đã sao chép mã' : 'Sao chép mã'}
              </button>
            </section>
          )}
          {loadingDashboard ? <div className="portal-loading"><span className="portal-spinner" /> Đang tải dashboard…</div> : null}

          {activeTab === 'overview' && <>
            <div className="portal-heading">
              <div><div className="portal-label"><span /> KHU VỰC CỦA BẠN</div><h1>Chào mừng trở lại.</h1><p>Quản lý license và các giao dịch Wayne tại đây.</p></div>
              <button className="portal-outline-button" onClick={() => void refreshDashboard()}><ArrowDownLeft size={15} /> Làm mới</button>
            </div>
            <div className="portal-stat-grid">
              <article><span>LICENSE ĐANG HOẠT ĐỘNG</span><strong>{activeLicenses}</strong><small>Trong tài khoản của bạn</small></article>
              <article><span>TỔNG LICENSE</span><strong>{dashboard.licenses.length}</strong><small>Trial và key đã mua</small></article>
              <article><span>ĐƠN CHỜ XÁC NHẬN</span><strong>{dashboard.orders.filter((order) => order.status === 'pending').length}</strong><small>Chuyển khoản thủ công</small></article>
            </div>
            <div className="portal-section-heading"><div><span className="portal-kicker">GẦN ĐÂY</span><h2>License của bạn</h2></div><button className="portal-inline-link" onClick={() => setActiveTab('licenses')}>Xem tất cả <ArrowRight size={14} /></button></div>
            <div className="portal-license-list">
              {dashboard.licenses.slice(0, 3).map((license) => <LicenseCard key={license.license_id} license={license} />)}
              {!dashboard.licenses.length && <EmptyState icon={<KeyRound size={20} />} title="Chưa có license" description="License trial hoặc key đã mua sẽ xuất hiện ở đây." action="Xem các gói key" onClick={() => setActiveTab('purchase')} />}
            </div>
            <div className="portal-share-banner">
              <div className="portal-share-icon"><Share2 size={19} /></div>
              <div><strong>Mời bạn bè, nhận thêm 3 ngày</strong><span>Chia sẻ link với bạn bè; mỗi license chỉ nhận thưởng một lần cho mỗi link.</span></div>
              <button onClick={() => setActiveTab('share')}>Tạo link <ArrowRight size={14} /></button>
            </div>
          </>}

          {activeTab === 'licenses' && <>
            <div className="portal-heading"><div><div className="portal-label"><span /> TÀI SẢN CỦA BẠN</div><h1>License của tôi</h1><p>Trạng thái và thời hạn được lấy trực tiếp từ server.</p></div></div>
            <div className="portal-license-list">
              {dashboard.licenses.map((license) => <LicenseCard key={license.license_id} license={license} />)}
              {!dashboard.licenses.length && <EmptyState icon={<KeyRound size={20} />} title="Chưa có license" description="Bạn có thể chọn gói mua hoặc kích hoạt trial bằng ứng dụng Wayne." action="Xem các gói key" onClick={() => setActiveTab('purchase')} />}
            </div>
            <section className="portal-contact-card">
              <div>
                <span className="portal-kicker">THANH TOÁN & KÍCH HOẠT</span>
                <h2>Liên hệ admin để hoàn tất đơn</h2>
                <p>
                  {contactOrder
                    ? <>Gửi mã đơn <code>{contactOrder.transfer_reference}</code> cho admin để xác nhận thanh toán và kích hoạt key.</>
                    : 'Chọn gói mua trước, sau đó gửi mã đơn cho admin để xác nhận thanh toán và kích hoạt key.'}
                </p>
              </div>
              <a href={adminTelegramUrl} target="_blank" rel="noopener noreferrer">
                Liên hệ admin trên Telegram <ArrowRight size={14} />
              </a>
            </section>
            <section className="portal-link-license">
              <div><span className="portal-kicker">ĐÃ CÓ KEY?</span><strong>Liên kết license vào tài khoản</strong><p>Nhập key mà bạn đã nhận từ ứng dụng để quản lý và nhận share reward.</p></div>
              <div><input value={licenseKeyInput} onChange={(event) => setLicenseKeyInput(event.currentTarget.value)} placeholder="Dán license key" aria-label="License key cần liên kết" /><button onClick={() => void linkLicense()} disabled={loading || !licenseKeyInput.trim()}>Liên kết <ArrowRight size={14} /></button></div>
            </section>
            <div className="portal-section-heading"><div><span className="portal-kicker">LỊCH SỬ</span><h2>Đơn mua key</h2></div></div>
            <OrderList orders={dashboard.orders} />
          </>}

          {activeTab === 'purchase' && <>
            <div className="portal-heading"><div><div className="portal-label"><span /> CHỌN GÓI PHÙ HỢP</div><h1>Mua thêm key.</h1><p>Chuyển khoản ngân hàng, license được cấp sau khi admin xác nhận.</p></div></div>
            <div className="portal-plan-grid">
              {plans.map((plan) => <article className={`portal-plan-card${'featured' in plan && plan.featured ? ' featured' : ''}`} key={plan.code}>
                {'featured' in plan && plan.featured && <span className="portal-plan-badge">ĐƯỢC CHỌN NHIỀU</span>}
                <span className="portal-plan-duration">{plan.duration}</span>
                <h2>{plan.name}</h2>
                <strong>{formatPrice(plan.price)}</strong>
                <button onClick={() => void placeOrder(plan.code)} disabled={loading}>{loading && selectedPlan === plan.code ? 'Đang tạo đơn…' : 'Chọn gói'} <ArrowRight size={14} /></button>
              </article>)}
            </div>
            {payment && <section className="portal-payment-card">
              <div className="portal-payment-heading"><span className="portal-payment-icon"><CreditCard size={18} /></span><div><span className="portal-kicker">CHUYỂN KHOẢN NGÂN HÀNG</span><h2>Thông tin thanh toán</h2></div></div>
              <p>Chuyển đúng số tiền và giữ nguyên nội dung để admin đối soát đơn hàng.</p>
              <dl>
                <div><dt>Ngân hàng</dt><dd>{payment.bank_name}</dd></div>
                <div><dt>Chủ tài khoản</dt><dd>{payment.account_name}</dd></div>
                <div><dt>Số tài khoản</dt><dd>{payment.account_number} <button aria-label="Sao chép số tài khoản" onClick={() => void copyText(payment.account_number, 'account')}>{copied === 'account' ? <Check size={14} /> : <Copy size={14} />}</button></dd></div>
                <div><dt>Nội dung chuyển khoản</dt><dd>{payment.transfer_note} <button aria-label="Sao chép nội dung chuyển khoản" onClick={() => void copyText(payment.transfer_note, 'reference')}>{copied === 'reference' ? <Check size={14} /> : <Copy size={14} />}</button></dd></div>
              </dl>
              <span className="portal-payment-footnote"><Clock3 size={14} /> Đơn sẽ ở trạng thái chờ xác nhận sau khi tạo.</span>
              <a className="portal-contact-link" href={adminTelegramUrl} target="_blank" rel="noopener noreferrer">
                Cần hỗ trợ? Liên hệ admin trên Telegram <ArrowRight size={14} />
              </a>
            </section>}
            <div className="portal-section-heading"><div><span className="portal-kicker">ĐƠN CỦA BẠN</span><h2>Lịch sử mua</h2></div></div>
            <OrderList orders={dashboard.orders} />
          </>}

          {activeTab === 'share' && <>
            <div className="portal-heading"><div><div className="portal-label"><span /> SHARE REWARD</div><h1>Chia sẻ điều tốt.</h1><p>Bạn và bạn bè có thể nhận thêm tối đa 3 ngày cho trial đang hoạt động.</p></div></div>
            <section className="portal-share-intro">
              <div className="portal-share-icon"><Sparkles size={20} /></div>
              <div><strong>Thưởng 3 ngày miễn phí</strong><p>Link có hiệu lực 24 giờ, tối đa 10 lượt nhận. Cùng HWID/license không thể nhận trùng; tổng bonus tối đa 30 ngày mỗi license.</p></div>
            </section>
            <div className="portal-section-heading"><div><span className="portal-kicker">LINK CỦA BẠN</span><h2>Tạo link chia sẻ</h2></div></div>
            <div className="portal-share-list">
              {dashboard.licenses.filter((license) => license.status === 'active').map((license) => (
                <article className="portal-share-row" key={license.license_id}>
                  <div className="portal-share-row-key"><span className="portal-status-dot" /><div><strong>{license.plan === 'trial' ? 'Trial license' : `${license.plan} license`}</strong><small>{license.key.slice(0, 12)}… · thưởng đã dùng {Math.floor(license.share_bonus_hours / 24)}/30 ngày</small></div></div>
                  {license.share_link ? (
                    <div className="portal-share-existing">
                      <span>{license.share_link.claim_count}/{license.share_link.max_claims} lượt</span>
                      <button onClick={() => void copyText(`${window.location.origin}/share/${license.share_link?.code}`, license.license_id)}>{copied === license.license_id ? <Check size={14} /> : <Copy size={14} />} Sao chép link</button>
                    </div>
                  ) : <button className="portal-small-button" onClick={() => void createShareLink(license.license_id)} disabled={loading}><Plus size={14} /> Tạo link</button>}
                </article>
              ))}
              {!dashboard.licenses.some((license) => license.status === 'active') && <EmptyState icon={<Share2 size={20} />} title="Chưa có license hoạt động" description="Cần license đang hoạt động để tạo link chia sẻ." action="Xem license" onClick={() => setActiveTab('licenses')} />}
            </div>
            <div className="portal-section-heading"><div><span className="portal-kicker">NHẬN THƯỞNG</span><h2>Nhập link bạn bè</h2></div></div>
            <div className="portal-claim-form">
              <label>Mã share hoặc đường dẫn
                <input value={claimCode} onChange={(event) => setClaimCode(event.currentTarget.value)} placeholder="Dán link hoặc mã share tại đây" />
              </label>
              <label>License trial đang hoạt động
                <select value={claimLicenseId} onChange={(event) => setClaimLicenseId(event.currentTarget.value)}>
                  <option value="">Chọn license trial</option>
                  {trialLicenses.map((license) => <option key={license.license_id} value={license.license_id}>{license.key}</option>)}
                </select>
              </label>
              <button className="portal-submit" onClick={() => {
                const match = claimCode.match(/(?:\/share\/)?([A-Za-z0-9_-]{20,128})\/?$/);
                if (!match) {
                  setError('Mã hoặc link share không hợp lệ.');
                  return;
                }
                setClaimCode(match[1]);
                void claimShare(match[1]);
              }} disabled={loading || !claimLicenseId}><BadgeCheck size={15} /> Nhận thêm 3 ngày</button>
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
    active: 'Đang hoạt động',
    expired: 'Đã hết hạn',
    revoked: 'Đã thu hồi',
    unactivated: 'Chưa kích hoạt',
  };
  return (
    <article className="portal-license-card">
      <div className="portal-license-icon"><KeyRound size={18} /></div>
      <div className="portal-license-info">
        <div className="portal-license-title"><strong>{license.plan === 'trial' ? 'Trial' : license.plan === 'lifetime' ? 'Lifetime' : `Gói ${license.plan}`}</strong><span className={`portal-license-status status-${license.status}`}>{statusText[license.status]}</span></div>
        <code>{license.key}</code>
        <div className="portal-license-meta">
          <span><Clock3 size={13} /> {license.plan === 'lifetime' ? 'Không giới hạn' : license.status === 'unactivated' ? 'Bắt đầu khi kích hoạt' : `Hết hạn ${formatDate(license.expires_at)}`}</span>
          {license.share_bonus_hours > 0 && <span><Share2 size={13} /> +{license.share_bonus_hours / 24} ngày share</span>}
        </div>
      </div>
    </article>
  );
}

function OrderList({ orders }: { orders: PurchaseOrder[] }) {
  if (!orders.length) return <div className="portal-empty-row">Chưa có đơn mua nào.</div>;
  const statusLabel = { pending: 'Chờ xác nhận', approved: 'Đã xác nhận', rejected: 'Từ chối' };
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
