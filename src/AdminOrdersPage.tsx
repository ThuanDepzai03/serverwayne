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
  return `${new Intl.NumberFormat('en-US').format(value)} VND`;
}

const planNames: Record<string, string> = {
  universal_hour: 'Wayne Universal · External + Internal · 1 hour',
  day: 'Wayne External · 1 day',
  month: 'Wayne External · 1 month',
  three_months: 'Wayne External · 3 months',
  lifetime: 'Wayne External · Lifetime',
  internal_day: 'Wayne Internal · Extreme · 1 day',
  internal_month: 'Wayne Internal · Extreme · 1 month',
  internal_three_months: 'Wayne Internal · Extreme · 3 months',
  internal_lifetime: 'Wayne Internal · Extreme · Lifetime',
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
        if (active) setError('Could not check the admin session.');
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
        ? 'The admin password is incorrect.'
        : 'Could not sign in or load orders.');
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
        setNotice('Payment confirmed and license created.');
      } else {
        setNotice('The order was rejected.');
      }
      await loadOrders();
    } catch (reviewError) {
      const code = reviewError instanceof Error ? reviewError.message : '';
      setError(code === 'order_not_pending'
        ? 'This order has already been processed.'
        : 'Could not update the order.');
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
      setError('Could not end the admin session.');
    }
  }

  return (
    <main className="admin-orders-page">
      <header className="admin-orders-header">
        <a href="/admin"><ArrowLeft size={16} /> License management</a>
        <div><CreditCard size={17} /> BANK TRANSFERS</div>
        {authenticated && <button onClick={() => void signOut()}><LogOut size={15} /> Sign out</button>}
      </header>
      {checking ? <div className="admin-orders-empty">Checking admin session…</div> : !authenticated ? (
        <section className="admin-orders-login">
          <div className="portal-auth-icon"><ShieldCheck size={19} /></div>
          <span className="portal-kicker">ADMIN ACCESS</span>
          <h1>Sign in to review orders</h1>
          <p>Use your admin session to view and process bank transfer orders.</p>
          <form onSubmit={(event) => void signIn(event)}>
            <label htmlFor="orders-admin-secret">Admin secret</label>
            <input id="orders-admin-secret" type="password" autoComplete="current-password" value={secret} onChange={(event) => setSecret(event.currentTarget.value)} required />
            {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
            <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Admin sign in'}</button>
          </form>
        </section>
      ) : (
        <section className="admin-orders-content">
          <div className="admin-orders-title">
            <div><span className="portal-kicker">WAYNE EXTERNAL & INTERNAL · ADMIN</span><h1>Purchase orders</h1><p>Confirm transfers to issue licenses for the correct Wayne edition.</p></div>
            <button onClick={() => void loadOrders()} disabled={busy}>Refresh</button>
          </div>
          {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
          {createdKey && <div className="admin-issued-key"><KeyRound size={15} /><span>New license</span><code>{createdKey}</code></div>}
          <div className="admin-order-list">
            {orders.map((order) => (
              <article key={order.id}>
                <div className="admin-order-main">
                  <strong>{planNames[order.plan_code] ?? order.plan_code}</strong>
                  <small>{order.transfer_reference} · {new Date(order.created_at).toLocaleString('en-US')}</small>
                  <code>{order.user_id}</code>
                </div>
                <strong className="admin-order-price">{price(order.price_vnd)}</strong>
                <span className={`portal-order-status order-${order.status}`}>{order.status === 'pending' ? 'Pending' : order.status === 'approved' ? 'Approved' : 'Rejected'}</span>
                {order.status === 'pending' ? <div className="admin-order-actions">
                  <button className="admin-order-approve" disabled={busy} onClick={() => void review(order, 'approve')}><Check size={14} /> Approve</button>
                  <button className="admin-order-reject" disabled={busy} onClick={() => void review(order, 'reject')}><X size={14} /> Reject</button>
                </div> : order.license_key ? <code className="admin-order-key">{order.license_key}</code> : null}
              </article>
            ))}
            {!orders.length && <div className="admin-orders-empty">No purchase orders yet.</div>}
          </div>
        </section>
      )}
    </main>
  );
}
