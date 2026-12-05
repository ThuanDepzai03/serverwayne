import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CreditCard,
  KeyRound,
  LogOut,
  ShieldCheck,
  X,
} from 'lucide-react';

type Order = {
  id: string;
  user_id: string;
  plan_code: string;
  price_vnd: number;
  transfer_reference: string;
  status: 'pending' | 'approved' | 'rejected';
  license_key: string | null;
  created_at: string;
  reviewed_at: string | null;
};
type Result = {
  authenticated?: boolean;
  orders?: Order[];
  result?: { order?: Order; license?: { key?: string } | null };
  error?: string;
};

async function requestJson(url: string, init?: RequestInit): Promise<Result> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' });
  const result = await response.json().catch(() => ({})) as Result;
  if (!response.ok) throw new Error(result.error ?? 'internal_error');
  return result;
}

function price(value: number) {
  return `${new Intl.NumberFormat('vi-VN').format(value)}đ`;
}

const planNames: Record<string, string> = {
  day: '1 ngày',
  month: '1 tháng',
  three_months: '3 tháng',
  lifetime: 'Lifetime',
};

export default function AdminOrdersPage() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [secret, setSecret] = useState('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createdKey, setCreatedKey] = useState('');

  async function loadOrders() {
    const result = await requestJson('/api/admin/orders');
    setOrders(result.orders ?? []);
  }

  useEffect(() => {
    let active = true;
    void requestJson('/api/admin/session')
      .then(async (result) => {
        if (!active) return;
        setAuthenticated(result.authenticated === true);
        if (result.authenticated) await loadOrders();
      })
      .catch(() => {
        if (active) setError('Không thể kiểm tra phiên admin.');
      })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await requestJson('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
      });
      setSecret('');
      setAuthenticated(true);
      await loadOrders();
    } catch (loginError) {
      setError(loginError instanceof Error && loginError.message === 'unauthorized'
        ? 'Mật khẩu admin không đúng.'
        : 'Không thể đăng nhập hoặc tải đơn hàng.');
    } finally {
      setBusy(false);
    }
  }

  async function review(order: Order, action: 'approve' | 'reject') {
    setBusy(true);
    setError('');
    setNotice('');
    setCreatedKey('');
    try {
      const result = await requestJson(`/api/admin/orders/${encodeURIComponent(order.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const key = result.result?.license?.key;
      if (action === 'approve' && key) {
        setCreatedKey(key);
        setNotice('Đã xác nhận thanh toán và tạo license.');
      } else {
        setNotice('Đơn hàng đã được từ chối.');
      }
      await loadOrders();
    } catch (reviewError) {
      const code = reviewError instanceof Error ? reviewError.message : '';
      setError(code === 'order_not_pending'
        ? 'Đơn này đã được xử lý trước đó.'
        : 'Không thể cập nhật đơn hàng.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await requestJson('/api/admin/logout', { method: 'POST' });
      setAuthenticated(false);
      setOrders([]);
    } catch {
      setError('Không thể đăng xuất khỏi phiên admin.');
    }
  }

  return (
    <main className="admin-orders-page">
      <header className="admin-orders-header">
        <a href="/admin"><ArrowLeft size={16} /> Quản lý license</a>
        <div><CreditCard size={17} /> ĐƠN CHUYỂN KHOẢN</div>
        {authenticated && <button onClick={() => void signOut()}><LogOut size={15} /> Đăng xuất</button>}
      </header>
      {checking ? <div className="admin-orders-empty">Đang kiểm tra phiên admin…</div> : !authenticated ? (
        <section className="admin-orders-login">
          <div className="portal-auth-icon"><ShieldCheck size={19} /></div>
          <span className="portal-kicker">ADMIN ACCESS</span>
          <h1>Đăng nhập để duyệt đơn</h1>
          <p>Dùng phiên admin hiện tại để xem và xử lý đơn chuyển khoản.</p>
          <form onSubmit={(event) => void signIn(event)}>
            <label htmlFor="orders-admin-secret">Admin secret</label>
            <input id="orders-admin-secret" type="password" autoComplete="current-password" value={secret} onChange={(event) => setSecret(event.currentTarget.value)} required />
            {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
            <button type="submit" disabled={busy}>{busy ? 'Đang đăng nhập…' : 'Đăng nhập admin'}</button>
          </form>
        </section>
      ) : (
        <section className="admin-orders-content">
          <div className="admin-orders-title">
            <div><span className="portal-kicker">WAYNE EXTERNAL · ADMIN</span><h1>Đơn mua key</h1><p>Xác nhận chuyển khoản để cấp license cho đúng tài khoản đặt mua.</p></div>
            <button onClick={() => void loadOrders()} disabled={busy}>Làm mới</button>
          </div>
          {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
          {createdKey && <div className="admin-issued-key"><KeyRound size={15} /><span>License mới</span><code>{createdKey}</code></div>}
          <div className="admin-order-list">
            {orders.map((order) => (
              <article key={order.id}>
                <div className="admin-order-main">
                  <strong>{planNames[order.plan_code] ?? order.plan_code}</strong>
                  <small>{order.transfer_reference} · {new Date(order.created_at).toLocaleString('vi-VN')}</small>
                  <code>{order.user_id}</code>
                </div>
                <strong className="admin-order-price">{price(order.price_vnd)}</strong>
                <span className={`portal-order-status order-${order.status}`}>{order.status === 'pending' ? 'Chờ xác nhận' : order.status === 'approved' ? 'Đã duyệt' : 'Từ chối'}</span>
                {order.status === 'pending' ? <div className="admin-order-actions">
                  <button className="admin-order-approve" disabled={busy} onClick={() => void review(order, 'approve')}><Check size={14} /> Duyệt</button>
                  <button className="admin-order-reject" disabled={busy} onClick={() => void review(order, 'reject')}><X size={14} /> Từ chối</button>
                </div> : order.license_key ? <code className="admin-order-key">{order.license_key}</code> : null}
              </article>
            ))}
            {!orders.length && <div className="admin-orders-empty">Chưa có đơn mua key.</div>}
          </div>
        </section>
      )}
    </main>
  );
}
