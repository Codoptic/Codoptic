/** Sample 3: a phone flow of three screens for a fictional pickup app, Civic blue look, 390 by 844 each. */
import type { SampleDesign } from './types';

const CSS = `
.screen{width:390px;height:844px;background:var(--colour-paper);color:var(--colour-ink);font-family:var(--font-body);position:relative;overflow:hidden;box-sizing:border-box}
.head{padding:64px 24px 16px}
.hk{font-size:14px;line-height:20px;color:var(--colour-muted);margin:0}
.ht{font-family:var(--font-display);font-size:32px;line-height:38px;margin:6px 0 0}
.card{margin:12px 24px 0;padding:18px 20px;border:1px solid var(--colour-muted);border-radius:var(--radius);display:flex;gap:20px;align-items:center;min-height:72px;box-sizing:border-box}
.ctime{font-size:16px;line-height:22px;font-weight:700;color:var(--colour-accent);margin:0}
.cname{font-size:18px;line-height:24px;margin:0}
.cmeta{font-size:14px;line-height:20px;color:var(--colour-muted);margin:2px 0 0}
.tabs{position:absolute;left:0;right:0;bottom:0;height:72px;display:flex;border-top:1px solid var(--colour-muted);background:var(--colour-paper)}
.tab{flex:1;display:flex;align-items:center;justify-content:center;font-size:12px;line-height:16px;color:var(--colour-muted);text-decoration:none;min-height:44px}
.tabon{color:var(--colour-accent);font-weight:700}
.cta{position:absolute;left:24px;right:24px;bottom:96px;height:56px;background:var(--colour-accent);color:#ffffff;font-size:18px;line-height:24px;font-weight:700;display:flex;align-items:center;justify-content:center;border-radius:var(--radius);text-decoration:none}
.back{font-size:16px;line-height:20px;color:var(--colour-accent);padding:12px 24px;display:inline-block;text-decoration:none}
.pname{font-family:var(--font-display);font-size:28px;line-height:34px;margin:0 24px}
.price{font-size:20px;line-height:28px;margin:8px 24px 0;color:var(--colour-muted)}
.lbl{font-size:14px;line-height:20px;text-transform:uppercase;letter-spacing:1px;color:var(--colour-muted);margin:32px 24px 12px}
.chips{display:flex;gap:8px;padding:0 24px;flex-wrap:wrap}
.chip{font-size:16px;line-height:20px;padding:12px 16px;border:1px solid var(--colour-ink);border-radius:var(--radius);text-decoration:none;color:var(--colour-ink)}
.chsel{background:var(--colour-ink);color:var(--colour-paper)}
.row{display:flex;justify-content:space-between;padding:14px 24px;border-bottom:1px solid var(--colour-muted);font-size:18px;line-height:24px}
.rv{color:var(--colour-ink);font-weight:700}
.note{font-size:14px;line-height:20px;color:var(--colour-muted);margin:24px 24px 0}
`;

const TABS = `<div data-cid="TAB-tabs" class="tabs">
    <a data-cid="TAB-t1" class="tab TAB-on1" href="#today">Today</a>
    <a data-cid="TAB-t2" class="tab TAB-on2" href="#menu">Menu</a>
    <a data-cid="TAB-t3" class="tab TAB-on3" href="#orders">Orders</a>
    <a data-cid="TAB-t4" class="tab TAB-on4" href="#account">Account</a>
  </div>`;

function tabs(prefix: string, active: number): string {
  let html = TABS.replace(/TAB-/g, `${prefix}-`);
  for (let i = 1; i <= 4; i++) html = html.replace(`class="tab ${prefix}-on${i}"`, i === active ? 'class="tab tabon"' : 'class="tab"');
  return html;
}

export const app: SampleDesign = {
  id: 'app',
  title: 'Tidewater pickup app',
  look: 'Civic blue',
  boards: [
    {
      name: 'Today',
      kind: 'screen',
      w: 390,
      h: 844,
      html: `<style>${CSS}</style>
<div data-cid="a1-root" class="screen">
  <div data-cid="a1-head" class="head">
    <p data-cid="a1-hk" class="hk">Tuesday, 9 March</p>
    <h1 data-cid="a1-ht" class="ht">Three pickups today</h1>
  </div>
  <div data-cid="a1-c1" class="card"><div data-cid="a1-c1t"><p data-cid="a1-c1a" class="ctime">07:40</p></div><div data-cid="a1-c1b"><p data-cid="a1-c1n" class="cname">Sourdough, large</p><p data-cid="a1-c1m" class="cmeta">Harbour Lane shop</p></div></div>
  <div data-cid="a1-c2" class="card"><div data-cid="a1-c2t"><p data-cid="a1-c2a" class="ctime">11:15</p></div><div data-cid="a1-c2b"><p data-cid="a1-c2n" class="cname">Rye and two rolls</p><p data-cid="a1-c2m" class="cmeta">Market stall</p></div></div>
  <div data-cid="a1-c3" class="card"><div data-cid="a1-c3t"><p data-cid="a1-c3a" class="ctime">17:30</p></div><div data-cid="a1-c3b"><p data-cid="a1-c3n" class="cname">Croissants, box of six</p><p data-cid="a1-c3m" class="cmeta">Tram shed kitchen</p></div></div>
  <a data-cid="a1-new" class="cta" href="#order">Order something new</a>
  ${tabs('a1', 1)}
</div>`,
    },
    {
      name: 'Order',
      kind: 'screen',
      w: 390,
      h: 844,
      html: `<style>${CSS}</style>
<div data-cid="a2-root" class="screen">
  <a data-cid="a2-back" class="back" href="#today">Back</a>
  <h1 data-cid="a2-name" class="pname">Sourdough, large</h1>
  <p data-cid="a2-price" class="price">[PLACEHOLDER: price]</p>
  <p data-cid="a2-lbl1" class="lbl">Slice</p>
  <div data-cid="a2-chips" class="chips">
    <a data-cid="a2-c1" class="chip chsel" href="#slice">Sliced</a>
    <a data-cid="a2-c2" class="chip" href="#whole">Whole loaf</a>
  </div>
  <p data-cid="a2-lbl2" class="lbl">Pickup</p>
  <div data-cid="a2-r1" class="row"><span data-cid="a2-r1a">Harbour Lane</span><span data-cid="a2-r1b" class="rv">Ready at 07:40</span></div>
  <div data-cid="a2-r2" class="row"><span data-cid="a2-r2a">Tram shed</span><span data-cid="a2-r2b" class="rv">Ready at 08:10</span></div>
  <p data-cid="a2-note" class="note">Kept for four days in the paper bag. Collect within an hour of the time shown.</p>
  <a data-cid="a2-add" class="cta" href="#confirm">Add to order</a>
  ${tabs('a2', 2)}
</div>`,
    },
    {
      name: 'Confirm',
      kind: 'screen',
      w: 390,
      h: 844,
      html: `<style>${CSS}</style>
<div data-cid="a3-root" class="screen">
  <a data-cid="a3-back" class="back" href="#order">Back</a>
  <h1 data-cid="a3-title" class="pname">Confirm pickup</h1>
  <div data-cid="a3-r1" class="row" style="flex-wrap:wrap;gap:8px"><span data-cid="a3-r1a">Sourdough, large</span><span data-cid="a3-r1b" class="rv">[PLACEHOLDER: price]</span></div>
  <div data-cid="a3-r2" class="row"><span data-cid="a3-r2a">Pickup</span><span data-cid="a3-r2b" class="rv">Harbour Lane, 07:40</span></div>
  <div data-cid="a3-r3" class="row"><span data-cid="a3-r3a">Paid with</span><span data-cid="a3-r3b" class="rv">Saved card</span></div>
  <p data-cid="a3-note" class="note">You can change the time until 20:00 the night before.</p>
  <a data-cid="a3-change" class="back" href="#order">Change the time</a>
  <a data-cid="a3-cta" class="cta" href="#done">Confirm pickup</a>
  ${tabs('a3', 3)}
</div>`,
    },
  ],
};
