import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowLeft, Check, LogOut, ShieldCheck, Trophy, X } from 'lucide-react';

type Prize = {
  place: number;
  team?: string | null;
  amount_cents: number;
};

type Payout = {
  place: number;
  team: string;
  amount_cents: number;
  paid_at: string | null;
  payment_reference: string | null;
};

type Quarter = {
  quarter_start: string;
  quarter_end: string;
  closed: boolean;
  finalized: boolean;
  can_finalize: boolean;
  pool_cents: number;
  prize_budget_cents: number;
  retained_cents: number;
  prizes: Prize[];
  first_place_team: string | null;
  second_place_team: string | null;
  third_place_team: string | null;
  payouts?: Payout[];
};

type TournamentSummary = {
  current?: {
    quarter_start: string;
    quarter_end: string;
    pool_cents: number;
    prize_budget_cents: number;
    retained_cents: number;
    prizes: Prize[];
  };
  quarters?: Quarter[];
};

type ApiResult = TournamentSummary & {
  authenticated?: boolean;
  result?: unknown;
  error?: string;
};

type Winners = {
  first: string;
  second: string;
  third: string;
};

async function requestJson(url: string, init?: RequestInit): Promise<ApiResult> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' });
  const result = await response.json() as ApiResult;
  if (!response.ok) throw new Error(result.error ?? 'internal_error');
  return result;
}

function quarterLabel(start: string) {
  const date = new Date(`${start}T00:00:00.000Z`);
  return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
}

function usd(cents: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(cents / 100);
}

function paidAtLabel(value: string) {
  return new Date(value).toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' });
}

function prizesFor(quarter: Quarter) {
  return [
    { place: 1, team: quarter.first_place_team, amount_cents: quarter.prizes[0]?.amount_cents ?? 0 },
    { place: 2, team: quarter.second_place_team, amount_cents: quarter.prizes[1]?.amount_cents ?? 0 },
    { place: 3, team: quarter.third_place_team, amount_cents: quarter.prizes[2]?.amount_cents ?? 0 },
  ];
}

export default function AdminTournamentPage() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checking, setChecking] = useState(true);
  const [secret, setSecret] = useState('');
  const [summary, setSummary] = useState<TournamentSummary | null>(null);
  const [winners, setWinners] = useState<Record<string, Winners>>({});
  const [paymentReferences, setPaymentReferences] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadSummary() {
    setSummary(await requestJson('/api/admin/tournament'));
  }

  useEffect(() => {
    let active = true;
    void requestJson('/api/admin/session')
      .then(async (result) => {
        if (!active) return;
        const signedIn = result.authenticated === true;
        setAuthenticated(signedIn);
        if (signedIn) {
          try {
            const nextSummary = await requestJson('/api/admin/tournament');
            if (active) setSummary(nextSummary);
          } catch {
            if (active) setError('Could not load tournament data.');
          }
        }
      })
      .catch(() => { if (active) setError('Could not check the admin session.'); })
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
      await loadSummary();
    } catch (loginError) {
      setError(loginError instanceof Error && loginError.message === 'unauthorized'
        ? 'The admin password is incorrect.'
        : 'Could not sign in or load tournament data.');
    } finally {
      setBusy(false);
    }
  }

  function updateWinner(quarterStart: string, field: keyof Winners, value: string) {
    setWinners((current) => {
      const previous = current[quarterStart] ?? { first: '', second: '', third: '' };
      return { ...current, [quarterStart]: { ...previous, [field]: value } };
    });
  }

  async function finalize(event: FormEvent<HTMLFormElement>, quarterStart: string) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    const values = winners[quarterStart] ?? { first: '', second: '', third: '' };
    try {
      await requestJson('/api/admin/tournament/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quarter_start: quarterStart,
          first_place_team: values.first,
          second_place_team: values.second,
          third_place_team: values.third,
        }),
      });
      setNotice(`${quarterLabel(quarterStart)} results finalized. Record and send payouts manually.`);
      await loadSummary();
    } catch (finalizeError) {
      const code = finalizeError instanceof Error ? finalizeError.message : '';
      setError(code === 'tournament_already_finalized'
        ? 'This quarter has already been finalized.'
        : code === 'tournament_quarter_not_closed'
          ? 'A quarter can only be finalized after it closes.'
          : 'Could not finalize the tournament results.');
    } finally {
      setBusy(false);
    }
  }

  async function markPayoutPaid(quarterStart: string, place: number) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await requestJson('/api/admin/tournament/payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quarter_start: quarterStart,
          place,
          payment_reference: paymentReferences[`${quarterStart}:${place}`] ?? '',
        }),
      });
      setNotice(`${quarterLabel(quarterStart)} · ${place === 1 ? '1st' : place === 2 ? '2nd' : '3rd'} place payout recorded.`);
      await loadSummary();
    } catch (payoutError) {
      const code = payoutError instanceof Error ? payoutError.message : '';
      setError(code === 'tournament_payout_already_marked'
        ? 'This payout has already been recorded.'
        : 'Could not record the payout.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await requestJson('/api/admin/logout', { method: 'POST' });
      setAuthenticated(false);
      setSummary(null);
    } catch {
      setError('Could not end the admin session.');
    }
  }

  const openQuarters = summary?.quarters?.filter((quarter) => quarter.can_finalize) ?? [];

  return (
    <main className="tournament-page">
      <header className="tournament-header">
        <a href="/admin"><ArrowLeft size={16} /> License management</a>
        <span><Trophy size={17} /> TOURNAMENT ADMIN</span>
        {authenticated && <button onClick={() => void signOut()}><LogOut size={15} /> Sign out</button>}
      </header>
      {checking ? <div className="tournament-empty">Checking admin session…</div> : !authenticated ? (
        <section className="admin-orders-login">
          <div className="portal-auth-icon"><ShieldCheck size={19} /></div>
          <span className="portal-kicker">ADMIN ACCESS</span>
          <h1>Sign in to manage prizes</h1>
          <p>Use your admin session to review quarter totals and publish tournament results.</p>
          <form onSubmit={(event) => void signIn(event)}>
            <label htmlFor="tournament-admin-secret">Admin secret</label>
            <input id="tournament-admin-secret" type="password" autoComplete="current-password" value={secret} onChange={(event) => setSecret(event.currentTarget.value)} required />
            {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
            <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Admin sign in'}</button>
          </form>
        </section>
      ) : (
        <div className="tournament-content tournament-admin-content">
          <div className="tournament-heading">
            <span className="portal-kicker">WAYNE EXTERNAL · ADMIN</span>
            <h1>Quarterly prize pool</h1>
            <p>Quarter boundaries follow Vietnam time (ICT). Approved purchases count when confirmed. Payouts are recorded here only and must be sent manually.</p>
          </div>
          {error && <div className="portal-alert portal-alert-error"><X size={15} />{error}</div>}
          {notice && <div className="portal-alert portal-alert-success"><Check size={15} />{notice}</div>}
          <div className="tournament-admin-heading">
            <h2>Current quarter · {summary?.current ? quarterLabel(summary.current.quarter_start) : '—'}</h2>
            <button type="button" onClick={() => void loadSummary()} disabled={busy}>Refresh</button>
          </div>
          {summary?.current && (
            <>
              <div className="tournament-admin-stats">
                <article><span>Eligible purchase pool</span><strong>{usd(summary.current.pool_cents)}</strong></article>
                <article><span>Prize budget · 65%</span><strong>{usd(summary.current.prize_budget_cents)}</strong></article>
                <article><span>Retained · 35%</span><strong>{usd(summary.current.retained_cents)}</strong></article>
              </div>
              <PrizeAdminCards prizes={summary.current.prizes} />
            </>
          )}

          <section className="tournament-history">
            <div className="tournament-section-heading">
              <div><span className="portal-kicker">CLOSED QUARTERS</span><h2>Results and payouts</h2></div>
            </div>
            <div className="tournament-history-list">
              {summary?.quarters?.filter((quarter) => quarter.closed).map((quarter) => (
                <article key={quarter.quarter_start}>
                  <div className="tournament-quarter-heading">
                    <div><span>{quarter.finalized ? 'FINALIZED' : 'AWAITING RESULTS'}</span><h2>{quarterLabel(quarter.quarter_start)}</h2></div>
                    <span className={`tournament-status${quarter.finalized ? ' is-final' : ''}`}>
                      {quarter.finalized ? 'Finalized' : 'Ready to finalize'}
                    </span>
                  </div>
                  <div className="tournament-admin-stats compact">
                    <article><span>Purchase pool</span><strong>{usd(quarter.pool_cents)}</strong></article>
                    <article><span>Prize budget</span><strong>{usd(quarter.prize_budget_cents)}</strong></article>
                    <article><span>Retained</span><strong>{usd(quarter.retained_cents)}</strong></article>
                  </div>
                  <PrizeAdminCards prizes={prizesFor(quarter)} />
                  {quarter.finalized && !!quarter.payouts?.length && (
                    <div className="tournament-payout-list">
                      {quarter.payouts.map((payout) => (
                        <div className="tournament-payout-row" key={payout.place}>
                          <div>
                            <strong>{payout.place === 1 ? '1st' : payout.place === 2 ? '2nd' : '3rd'} place · {payout.team}</strong>
                            <span>{usd(payout.amount_cents)}</span>
                          </div>
                          {payout.paid_at ? (
                            <p>Paid {paidAtLabel(payout.paid_at)} ICT{payout.payment_reference ? ` · Ref: ${payout.payment_reference}` : ''}</p>
                          ) : (
                            <div className="tournament-payout-actions">
                              <input
                                aria-label={`${payout.team} payment reference`}
                                maxLength={120}
                                placeholder="Optional transfer reference"
                                value={paymentReferences[`${quarter.quarter_start}:${payout.place}`] ?? ''}
                                onChange={(event) => {
                                  const value = event.currentTarget.value;
                                  setPaymentReferences((current) => ({
                                    ...current,
                                    [`${quarter.quarter_start}:${payout.place}`]: value,
                                  }));
                                }}
                              />
                              <button type="button" disabled={busy} onClick={() => void markPayoutPaid(quarter.quarter_start, payout.place)}>
                                Mark paid
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {quarter.can_finalize && (
                    <form className="tournament-winner-form" onSubmit={(event) => void finalize(event, quarter.quarter_start)}>
                      {(['first', 'second', 'third'] as const).map((place, index) => (
                        <label key={place}>
                          {index + 1}{index === 0 ? 'st' : index === 1 ? 'nd' : 'rd'} place team
                          <input
                            maxLength={80}
                            required
                            value={winners[quarter.quarter_start]?.[place] ?? ''}
                            onChange={(event) => updateWinner(quarter.quarter_start, place, event.currentTarget.value)}
                          />
                        </label>
                      ))}
                      <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Finalize results'}</button>
                    </form>
                  )}
                </article>
              ))}
              {!openQuarters.length && !summary?.quarters?.some((quarter) => quarter.closed) && (
                <div className="tournament-empty">There are no closed quarters to finalize yet.</div>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

function PrizeAdminCards({ prizes }: { prizes: Prize[] }) {
  return (
    <div className="tournament-prize-grid">
      {prizes.map((prize) => (
        <article className={`tournament-prize-card place-${prize.place}`} key={prize.place}>
          <div className="tournament-prize-icon"><Trophy size={17} /></div>
          <span>{prize.place === 1 ? '1st place' : prize.place === 2 ? '2nd place' : '3rd place'}</span>
          <strong>{usd(prize.amount_cents)}</strong>
          {prize.team && <small>{prize.team}</small>}
        </article>
      ))}
    </div>
  );
}
