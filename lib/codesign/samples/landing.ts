/** Sample 2: a landing page for a fictional bakery, Night signal look, 1280 wide and fluid in height. */
import type { SampleDesign } from './types';

const CSS = `
.root{width:100%;background:var(--colour-paper);color:var(--colour-ink);font-family:var(--font-body);box-sizing:border-box}
.nav{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:16px;min-height:88px;padding:16px 64px}
.brand{font-family:var(--font-display);font-size:24px;line-height:28px;margin:0}
.links{display:flex;flex-wrap:wrap;gap:12px 32px;align-items:center}
.navlink{font-size:16px;line-height:20px;padding:12px 16px;color:var(--colour-muted);text-decoration:none}
.btn{display:inline-block;font-size:16px;line-height:20px;padding:12px 22px;background:var(--colour-accent);color:var(--colour-paper);text-decoration:none;font-weight:700;border-radius:var(--radius)}
.ghost{display:inline-block;font-size:16px;line-height:20px;padding:11px 21px;border:1px solid var(--colour-ink);color:var(--colour-ink);text-decoration:none;border-radius:var(--radius)}
.hero{display:flex;flex-wrap:wrap;gap:48px 64px;align-items:center;padding:72px 64px 96px}
.hl{flex:1 1 420px;min-width:0}
.kicker{font-size:14px;line-height:20px;letter-spacing:2px;text-transform:uppercase;color:var(--colour-accent);margin:0 0 20px}
.h1{font-family:var(--font-display);font-size:88px;line-height:92px;font-weight:400;margin:0}
.lede{font-size:22px;line-height:32px;color:var(--colour-muted);margin:28px 0 36px;max-width:540px}
.actions{display:flex;flex-wrap:wrap;gap:16px}
.art{flex:0 1 480px;width:480px;max-width:100%;height:auto;aspect-ratio:1/1}
.stats{display:flex;flex-wrap:wrap;gap:32px 48px;padding:40px 64px;border-top:1px solid var(--colour-ink)}
.stat{flex:1 1 200px;min-width:0}
.sn{font-family:var(--font-display);font-size:56px;line-height:60px;margin:0;color:var(--colour-accent)}
.sl{font-size:16px;line-height:24px;color:var(--colour-muted);margin:8px 0 0}
.feat{display:flex;flex-wrap:wrap;gap:48px 64px;padding:96px 64px}
.fbig{flex:1.3 1 380px;min-width:0}
.fh{font-family:var(--font-display);font-size:48px;line-height:56px;font-weight:400;margin:0 0 24px}
.fp{font-size:20px;line-height:32px;color:var(--colour-muted);margin:0}
.fside{flex:1 1 280px;display:flex;flex-direction:column;gap:40px;min-width:0}
.fitem{border-top:1px solid var(--colour-ink);padding-top:20px}
.fk{font-size:14px;line-height:20px;letter-spacing:2px;text-transform:uppercase;color:var(--colour-accent);margin:0 0 8px}
.ft{font-size:22px;line-height:30px;margin:0}
.quote{padding:96px 64px;background:var(--colour-paper);color:var(--colour-ink)}
.qt{font-family:var(--font-display);font-size:48px;line-height:60px;font-weight:400;margin:0;max-width:960px;overflow-wrap:anywhere}
.qa{font-size:16px;line-height:24px;margin:28px 0 0;color:var(--colour-accent)}
.foot{display:flex;flex-wrap:wrap;gap:12px 24px;justify-content:space-between;padding:32px 64px;font-size:14px;line-height:20px;color:var(--colour-muted)}
`;

export const landing: SampleDesign = {
  id: 'landing',
  title: 'Tidewater Bakery landing page',
  look: 'Night signal',
  boards: [
    {
      name: 'Home',
      kind: 'screen',
      w: 1280,
      h: 2000,
      fluid: true,
      html: `<style>${CSS}</style>
<div data-cid="ld-root" class="root">
  <nav data-cid="ld-nav" class="nav">
    <p data-cid="ld-brand" class="brand">Tidewater</p>
    <div data-cid="ld-links" class="links">
      <a data-cid="ld-l1" class="navlink" href="#menu">Menu</a>
      <a data-cid="ld-l2" class="navlink" href="#shops">Shops</a>
      <a data-cid="ld-l3" class="navlink" href="#wholesale">Wholesale</a>
      <a data-cid="ld-btn" class="btn" href="#book">Book a tasting</a>
    </div>
  </nav>
  <section data-cid="ld-hero" class="hero">
    <div data-cid="ld-hl" class="hl">
      <p data-cid="ld-kick" class="kicker">Sourdough, every morning, since 2019</p>
      <h1 data-cid="ld-h1" class="h1">Bread that is ready before the tram arrives.</h1>
      <p data-cid="ld-lede" class="lede">Three shops, one kitchen in the old tram shed, and a loaf that keeps for four days. Order ahead and collect in ten minutes.</p>
      <div data-cid="ld-actions" class="actions">
        <a data-cid="ld-cta" class="btn" href="#order">Order for pickup</a>
        <a data-cid="ld-cta2" class="ghost" href="#menu">See the menu</a>
      </div>
    </div>
    <svg data-cid="ld-art" class="art" viewBox="0 0 480 480">
      <circle data-cid="ld-c1" cx="240" cy="240" r="230" fill="#1b2029"/>
      <circle data-cid="ld-c2" cx="240" cy="240" r="170" fill="#c6f432"/>
      <ellipse data-cid="ld-c3" cx="240" cy="250" rx="120" ry="92" fill="#0f1115"/>
      <line data-cid="ld-c4" x1="120" y1="250" x2="360" y2="250" stroke="#c6f432" stroke-width="3"/>
    </svg>
  </section>
  <section data-cid="ld-stats" class="stats">
    <div data-cid="ld-s1" class="stat"><p data-cid="ld-s1n" class="sn">3</p><p data-cid="ld-s1l" class="sl">shops, two in the city and one at the market</p></div>
    <div data-cid="ld-s2" class="stat"><p data-cid="ld-s2n" class="sn">4 days</p><p data-cid="ld-s2l" class="sl">how long a loaf keeps in its paper bag</p></div>
    <div data-cid="ld-s3" class="stat"><p data-cid="ld-s3n" class="sn">10 min</p><p data-cid="ld-s3l" class="sl">from order to pickup at any shop</p></div>
  </section>
  <section data-cid="ld-feat" class="feat">
    <div data-cid="ld-fbig" class="fbig">
      <h2 data-cid="ld-fh" class="fh">We bake at night so the morning is quiet.</h2>
      <p data-cid="ld-fp" class="fp">Starters are fed at ten, shaped at four and baked before six. Nothing is frozen, nothing is reheated, and the kitchen closes when the last loaf is cool.</p>
    </div>
    <div data-cid="ld-fside" class="fside">
      <div data-cid="ld-f1" class="fitem"><p data-cid="ld-f1k" class="fk">Wholesale</p><p data-cid="ld-f1t" class="ft">Weekly drops for cafés, twelve-month terms.</p></div>
      <div data-cid="ld-f2" class="fitem"><p data-cid="ld-f2k" class="fk">Events</p><p data-cid="ld-f2t" class="ft">Markets and weddings, booked with two weeks’ notice.</p></div>
    </div>
  </section>
  <section data-cid="ld-quote" class="quote">
    <p data-cid="ld-qt" class="qt">The first bakery I have used that tells me the time it was baked.</p>
    <p data-cid="ld-qa" class="qa">Café owner, Harbour Lane</p>
  </section>
  <footer data-cid="ld-foot" class="foot"><span data-cid="ld-fa">Tidewater Bakery, 14 Harbour Lane</span><span data-cid="ld-fb">Open 6am to 2pm</span></footer>
</div>`,
    },
  ],
};
