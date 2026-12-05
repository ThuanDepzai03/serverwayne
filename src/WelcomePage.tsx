import { ArrowDown, ArrowUpRight, Sparkles } from 'lucide-react';

export default function WelcomePage() {
  return (
    <main className="welcome-page">
      <header className="welcome-nav">
        <a className="welcome-brand" href="/" aria-label="Wayne External home">
          <span className="welcome-brand-mark">
            <img src="/wayne-purple-ribbon-logo.png" alt="" />
          </span>
          <span>WAYNE<span className="welcome-brand-light">EXTERNAL</span></span>
        </a>
        <nav className="welcome-nav-links" aria-label="Main navigation">
          <a href="#welcome">Chào mừng</a>
          <a href="#community">Cộng đồng</a>
        </nav>
        <div className="welcome-nav-actions">
          <a className="welcome-nav-login" href="/login">Đăng nhập</a>
          <a className="welcome-nav-cta" href="/register">
            Tạo tài khoản <ArrowUpRight size={15} />
          </a>
        </div>
      </header>

      <section className="welcome-hero" id="welcome">
        <div className="welcome-copy">
          <div className="welcome-eyebrow"><span /> CỘNG ĐỒNG SERVER RIÊNG</div>
          <h1>Nơi bạn<br /><span>thuộc về.</span></h1>
          <p>
            Chào mừng bạn đến với Wayne External — không gian dành riêng cho
            cộng đồng server của chúng ta.
          </p>
          <div className="welcome-actions">
            <a className="welcome-primary-action" href="/register">
              Tạo tài khoản <ArrowUpRight size={17} />
            </a>
            <a className="welcome-secondary-action" href="/login">
              Đăng nhập <ArrowDown size={16} />
            </a>
          </div>
          <div className="welcome-note">
            <Sparkles size={15} />
            <span>Dành cho cộng đồng của chúng ta. Chào mừng bạn.</span>
          </div>
        </div>

        <div className="welcome-art" aria-label="Wayne External brand artwork">
          <div className="welcome-art-orbit welcome-art-orbit-one" />
          <div className="welcome-art-orbit welcome-art-orbit-two" />
          <div className="welcome-art-glow" />
          <div className="welcome-art-card">
            <div className="welcome-art-topline">
              <span className="welcome-art-dot" />
              <span>CỘNG ĐỒNG WAYNE</span>
              <span className="welcome-art-index">01 / 01</span>
            </div>
            <div className="welcome-emblem">
              <img src="/wayne-purple-ribbon-logo.png" alt="Wayne External logo" />
            </div>
            <div className="welcome-art-caption">
              <span>CHÀO MỪNG ĐẾN VỚI</span>
              <strong>WAYNE<span> EXTERNAL</span></strong>
            </div>
            <div className="welcome-art-footer">
              <span>SERVER RIÊNG</span>
              <span>DÀNH CHO CỘNG ĐỒNG</span>
            </div>
          </div>
          <div className="welcome-float-tag">Không gian của riêng chúng ta <span>↗</span></div>
        </div>
      </section>

      <section className="welcome-community" id="community">
        <div>
          <span className="welcome-section-label">WAYNE EXTERNAL</span>
          <h2>Rất vui vì bạn đã đến.</h2>
        </div>
        <p>
          Đây là nơi gặp gỡ của cộng đồng server riêng Wayne. Hãy thoải mái
          khám phá và tận hưởng khoảng thời gian của bạn.
        </p>
        <a href="#welcome" aria-label="Back to top"><ArrowUpRight size={19} /></a>
      </section>

      <footer className="welcome-footer">
        <a className="welcome-footer-brand" href="/">
          <img src="/wayne-purple-ribbon-logo.png" alt="" />
          <span>WAYNE EXTERNAL</span>
        </a>
        <span>© {new Date().getFullYear()} Wayne External</span>
        <span>Dành cho cộng đồng Wayne</span>
      </footer>
    </main>
  );
}
