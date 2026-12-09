import { useEffect, useState } from 'react';
import { ArrowLeft, Award, Trophy } from 'lucide-react';

type Prize = {
  place: number;
  team?: string | null;
  amount_cents: number;
};

type PublicQuarter = {
  quarter_start: string;
  quarter_end: string;
  status: 'estimated' | 'finalized';
  prizes: Prize[];
};

type TournamentData = {
  current?: PublicQuarter;
  history?: PublicQuarter[];
};

async function loadPrizes(): Promise<TournamentData> {
  const response = await fetch('/api/tournament/prizes', { credentials: 'same-origin' });
  const data = await response.json() as TournamentData & { error?: string };
  if (!response.ok) throw new Error(data.error ?? 'Could not load tournament prizes.');
  return data;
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

function PrizeCards({ prizes }: { prizes: Prize[] }) {
  return (
    <div className="tournament-prize-grid">
      {prizes.map((prize) => (
        <article className={`tournament-prize-card place-${prize.place}`} key={prize.place}>
          <div className="tournament-prize-icon">
            {prize.place === 1 ? <Trophy size={19} /> : <Award size={18} />}
          </div>
          <span>{prize.place === 1 ? '1st place' : prize.place === 2 ? '2nd place' : '3rd place'}</span>
          <strong>{usd(prize.amount_cents)}</strong>
          {prize.team && <small>{prize.team}</small>}
        </article>
      ))}
    </div>
  );
}

export default function TournamentPage() {
  const [data, setData] = useState<TournamentData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void loadPrizes()
      .then((result) => { if (active) setData(result); })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Could not load tournament prizes.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <main className="tournament-page">
      <header className="tournament-header">
        <a href="/"><ArrowLeft size={16} /> Wayne External</a>
        <span><Trophy size={17} /> QUARTERLY TOURNAMENT</span>
        <a href="/login">Sign in</a>
      </header>
      <div className="tournament-content">
        <div className="tournament-heading">
          <div className="tournament-heading-copy">
            <span className="portal-kicker">WAYNE COMMUNITY</span>
            <h1>Quarterly tournament prizes</h1>
            <p>Quarter boundaries follow Vietnam time (ICT). Prize estimates update as purchases are approved; final results are published after each quarter closes.</p>
          </div>
        </div>

        {error && <div className="portal-alert portal-alert-error">{error}</div>}
        {loading ? <div className="tournament-empty">Loading prize information…</div> : data?.current ? (
          <section className="tournament-quarter">
            <div className="tournament-quarter-heading">
              <div>
                <span>{data.current.status === 'finalized' ? 'FINAL RESULTS' : 'CURRENT QUARTER · ESTIMATED'}</span>
                <h2>{quarterLabel(data.current.quarter_start)}</h2>
              </div>
              <span className={`tournament-status${data.current.status === 'finalized' ? ' is-final' : ''}`}>
                {data.current.status === 'finalized' ? 'Finalized' : 'Prize estimate'}
              </span>
            </div>
            <PrizeCards prizes={data.current.prizes} />
            {data.current.status !== 'finalized' && (
              <p className="tournament-note">Prizes are distributed in a 50:25:10 ratio. Estimates are not final until the quarter closes.</p>
            )}
          </section>
        ) : !error ? <div className="tournament-empty">Prize information is not available yet.</div> : null}

        {!!data?.history?.length && (
          <section className="tournament-history">
            <div className="tournament-section-heading">
              <div><span className="portal-kicker">PAST RESULTS</span><h2>Previous quarters</h2></div>
            </div>
            <div className="tournament-history-list">
              {data.history.map((quarter) => (
                <article key={quarter.quarter_start}>
                  <div className="tournament-history-title">
                    <strong>{quarterLabel(quarter.quarter_start)}</strong>
                    <span>Final results</span>
                  </div>
                  <PrizeCards prizes={quarter.prizes} />
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
