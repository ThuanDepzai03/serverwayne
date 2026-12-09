import { ArrowDown, ArrowUpRight, Sparkles } from 'lucide-react';

export default function WelcomePage() {
  return (
    <main className="welcome-page">
      <header className="welcome-nav">
        <a className="welcome-brand" href="/" aria-label="Wayne External home">
          <span className="welcome-brand-mark">
            <img src="/wayne-purple-ribbon-logo.png" alt="" />
          </span>
          <span>WAYNE<span className="welcome-brand-light">EXTREME</span></span>
        </a>
        <nav className="welcome-nav-links" aria-label="Main navigation">
          <a href="#welcome">Welcome</a>
          <a href="https://discord.gg/SHW5pSkAb" target="_blank" rel="noopener noreferrer">Community</a>
          <a href="/tournament">Tournament prizes</a>
        </nav>
        <div className="welcome-nav-actions">
          <a className="welcome-nav-login" href="/login">Sign in</a>
          <a className="welcome-nav-cta" href="/register">
            Create account <ArrowUpRight size={15} />
          </a>
        </div>
      </header>

      <section className="welcome-hero" id="welcome">
        <div className="welcome-copy">
          <div className="welcome-eyebrow"><span /> YOUR WAYNE COMMUNITY</div>
          <h1>Get Tools.<br /><span>Dominate Games.</span></h1>
          <p>
            Tired of running into cheaters every time you play? Frustrated when the enemy team is blatantly hacking and there's nothing you can do about it? 😂
</p> 
<p>
We've got your back. We offer the same kind of service at just HALF their price — and chances are, we're even better at what we do. 😉
          </p>
          <div className="welcome-actions">
            <a className="welcome-primary-action" href="/register">
              Create account <ArrowUpRight size={17} />
            </a>
            <a className="welcome-secondary-action" href="/login">
              Sign in <ArrowDown size={16} />
            </a>
          </div>
          <div className="welcome-note">
            <Sparkles size={15} />
            <span>Made for our community. You belong here.</span>
          </div>
        </div>

        <div className="welcome-art" aria-label="Wayne External brand artwork">
          <div className="welcome-art-orbit welcome-art-orbit-one" />
          <div className="welcome-art-orbit welcome-art-orbit-two" />
          <div className="welcome-art-glow" />
          <div className="welcome-art-card">
            <div className="welcome-art-topline">
              <span className="welcome-art-dot" />
              <span>WAYNE COMMUNITY</span>
              <span className="welcome-art-index">01 / 01</span>
            </div>
            <div className="welcome-emblem">
              <img src="/wayne-purple-ribbon-logo.png" alt="Wayne External logo" />
            </div>
            <div className="welcome-art-caption">
              <span>WELCOME TO</span>
              <strong>WAYNE<span> EXTREME</span></strong>
            </div>
            <div className="welcome-art-footer">
              <span>PRIVATE SERVER</span>
              <span>MADE FOR THE COMMUNITY</span>
            </div>
          </div>
          <div className="welcome-float-tag">A space of our own <span>↗</span></div>
        </div>
      </section>

      <section className="welcome-community" id="community">
        <div>
          <span className="welcome-section-label">WAYNE EXTERNAL</span>
          <h2>We’re glad you’re here.</h2>
        </div>
        <p>
          A gathering place for the Wayne community. Explore, connect, and make yourself at home.
        </p>
        <a href="#welcome" aria-label="Back to top"><ArrowUpRight size={19} /></a>
      </section>

      <footer className="welcome-footer">
        <a className="welcome-footer-brand" href="/">
          <img src="/wayne-purple-ribbon-logo.png" alt="" />
          <span>WAYNE EXTERNAL</span>
        </a>
        <span>© {new Date().getFullYear()} Wayne External</span>
        <span>Made for the Wayne community</span>
        <nav className="welcome-footer-socials" aria-label="Community links">
          <a href="https://discord.gg/SHW5pSkAb" target="_blank" rel="noopener noreferrer">Discord</a>
          <a href="https://t.me/+enKquWNQbLI1ZDE1" target="_blank" rel="noopener noreferrer">Telegram</a>
        </nav>
      </footer>
    </main>
  );
}
