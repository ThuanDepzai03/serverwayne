import { ArrowRight, Clock3, KeyRound, ShieldCheck, UserRound } from 'lucide-react';

export default function DevTrialUserPreview() {
  return (
    <main className="portal-dashboard dev-trial-preview">
      <aside className="portal-sidebar">
        <a className="portal-brand" href="/">
          <span><img src="/wayne-purple-ribbon-logo.png" alt="" /></span>
          WAYNE<span className="portal-brand-light">EXTERNAL</span>
        </a>
        <div className="portal-sidebar-label">ACCOUNT</div>
        <nav className="portal-nav" aria-label="Test user preview">
          <button className="active" type="button"><KeyRound size={17} /> My licenses</button>
        </nav>
        <div className="portal-sidebar-bottom">
          <div className="portal-user-mini">
            <span className="portal-avatar"><UserRound size={17} /></span>
            <span>trial-preview@example.test</span>
          </div>
          <a className="portal-signout" href="/">Back to home <ArrowRight size={15} /></a>
        </div>
      </aside>

      <section className="portal-main">
        <header className="portal-topbar">
          <div><span>WAYNE</span><i>/</i><strong>Trial preview</strong></div>
          <span className="portal-session"><span /> Local preview</span>
        </header>
        <div className="portal-content">
          <div className="dev-trial-notice" role="status">
            <ShieldCheck size={17} />
            <div>
              <strong>Local test preview</strong>
              <span>Demo data only. This page does not create an account, access Supabase, or change license data.</span>
            </div>
          </div>
          <div className="portal-heading">
            <div>
              <div className="portal-label"><span /> TEST USER</div>
              <h1>Trial account</h1>
              <p>Preview of a user account with an active trial license.</p>
            </div>
          </div>
          <div className="portal-stat-grid">
            <article><span>ACTIVE LICENSES</span><strong>1</strong><small>Local sample</small></article>
            <article><span>LICENSE TYPE</span><strong>Trial</strong><small>External edition</small></article>
            <article><span>TIME REMAINING</span><strong>72h</strong><small>Sample value only</small></article>
          </div>
          <div className="portal-section-heading">
            <div><span className="portal-kicker">SAMPLE DATA</span><h2>Your licenses</h2></div>
          </div>
          <div className="portal-license-list">
            <article className="portal-license-card">
              <div className="portal-license-icon"><KeyRound size={18} /></div>
              <div className="portal-license-info">
                <div className="portal-license-title">
                  <strong>Trial license</strong>
                  <span className="portal-license-status status-active">Active · Demo</span>
                </div>
                <code>TRIAL-PREVIEW-NOT-A-REAL-KEY</code>
                <div className="portal-license-meta">
                  <span><Clock3 size={13} /> 72 hours remaining</span>
                  <span><ShieldCheck size={13} /> Not connected to a device</span>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>
    </main>
  );
}
