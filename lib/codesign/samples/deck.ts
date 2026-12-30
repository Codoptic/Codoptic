/** Sample 1: a five-slide deck for a fictional studio, Quiet paper look, 1280 by 720. Written by hand as a model would. */
import type { SampleDesign } from './types';

const SLIDE_CSS = `
.root{width:1280px;height:720px;background:var(--colour-paper);color:var(--colour-ink);font-family:var(--font-body);position:relative;overflow:hidden;box-sizing:border-box}
.kicker{font-size:18px;letter-spacing:2px;text-transform:uppercase;color:var(--colour-accent);margin:0;position:absolute;left:80px;top:72px}
.title{font-family:var(--font-display);font-size:104px;line-height:98px;font-weight:400;margin:0;position:absolute;left:80px;top:124px;width:860px;height:220px}
.sub{font-size:26px;line-height:36px;color:var(--colour-muted);margin:0;position:absolute;left:80px;top:372px;width:620px}
.dot{position:absolute;right:80px;top:72px;width:160px;height:160px;border-radius:80px;background:var(--colour-accent)}
.foot{position:absolute;left:80px;right:80px;bottom:40px;border-top:2px solid var(--colour-ink);padding-top:16px;font-size:18px;line-height:24px;color:var(--colour-muted);display:flex;justify-content:space-between}
.big{font-family:var(--font-display);font-size:240px;line-height:256px;height:280px;color:var(--colour-accent);margin:0;position:absolute;left:80px;top:120px;width:700px}
.biglabel{font-size:34px;line-height:44px;margin:0;position:absolute;left:780px;top:190px;width:420px}
.row{position:absolute;left:80px;right:80px;bottom:96px;display:flex;gap:48px}
.stat{flex:1;border-top:2px solid var(--colour-ink);padding-top:16px}
.num{font-family:var(--font-display);font-size:56px;line-height:60px;margin:0}
.lab{font-size:20px;line-height:28px;color:var(--colour-muted);margin:6px 0 0}
.h2{font-family:var(--font-display);font-size:64px;line-height:70px;font-weight:400;margin:0;position:absolute;left:80px;top:96px;width:1000px;height:150px}
.col{position:absolute;top:300px;width:520px}
.colhead{font-size:20px;line-height:28px;text-transform:uppercase;letter-spacing:2px;color:var(--colour-accent);margin:0 0 16px;border-top:2px solid var(--colour-ink);padding-top:14px}
.item{font-size:26px;line-height:36px;margin:0 0 18px}
.tbl{position:absolute;left:80px;top:200px;width:1120px}
.tr{display:flex;border-bottom:1px solid var(--colour-muted);padding:18px 0}
.hrow{display:flex;padding:14px 0 16px;border-bottom:2px solid var(--colour-ink);font-size:18px;line-height:24px;text-transform:uppercase;letter-spacing:2px;color:var(--colour-muted)}
.c1{width:520px;font-size:26px;line-height:34px}
.c2{width:300px;font-size:26px;line-height:34px}
.c3{width:300px;font-size:26px;line-height:34px;color:var(--colour-accent)}
.close{position:absolute;left:0;top:0;width:1280px;height:720px;background:var(--colour-ink);color:var(--colour-paper)}
.quote{font-family:var(--font-display);font-size:60px;line-height:72px;margin:0;position:absolute;left:80px;top:150px;width:1000px}
.steps{position:absolute;left:80px;top:430px;width:1000px;font-size:26px;line-height:36px}
.step{margin:0 0 14px;display:flex;gap:24px}
.n{font-family:var(--font-display);color:var(--colour-accent);width:48px}
`;

export const deck: SampleDesign = {
  id: 'deck',
  title: 'Tidewater Studio 2027 plan',
  look: 'Quiet paper',
  boards: [
    {
      name: 'Title',
      kind: 'slide',
      w: 1280,
      h: 720,
      html: `<style>${SLIDE_CSS}</style>
<div data-cid="s1-root" class="root">
  <p data-cid="s1-kicker" class="kicker">Board pack · March 2027</p>
  <h1 data-cid="s1-title" class="title">Tidewater Studio: the 2027 plan</h1>
  <p data-cid="s1-sub" class="sub">Fewer projects, longer contracts and a bakery in the old tram shed. Five slides, one decision.</p>
  <div data-cid="s1-dot" class="dot"></div>
  <div data-cid="s1-foot" class="foot"><span data-cid="s1-f1">Harbour Lane Studio</span><span data-cid="s1-f2">1 / 5</span></div>
</div>`,
    },
    {
      name: 'Growth',
      kind: 'slide',
      w: 1280,
      h: 720,
      html: `<style>${SLIDE_CSS}</style>
<div data-cid="s2-root" class="root">
  <p data-cid="s2-kicker" class="kicker">Where we are</p>
  <p data-cid="s2-big" class="big">3.2×</p>
  <p data-cid="s2-label" class="biglabel">Growth in repeat orders since the 2025 menu change, across all three shops.</p>
  <div data-cid="s2-row" class="row">
    <div data-cid="s2-a" class="stat"><p data-cid="s2-a-n" class="num">41</p><p data-cid="s2-a-l" class="lab">wholesale accounts</p></div>
    <div data-cid="s2-b" class="stat"><p data-cid="s2-b-n" class="num">6.8</p><p data-cid="s2-b-l" class="lab">days of stock on the shelf</p></div>
    <div data-cid="s2-c" class="stat"><p data-cid="s2-c-n" class="num" style="font-size:40px">[PLACEHOLDER]</p><p data-cid="s2-c-l" class="lab">gross margin, confirmed by finance</p></div>
  </div>
  <div data-cid="s2-foot" class="foot"><span data-cid="s2-f1">Harbour Lane Studio</span><span data-cid="s2-f2">2 / 5</span></div>
</div>`,
    },
    {
      name: 'Choices',
      kind: 'slide',
      w: 1280,
      h: 720,
      html: `<style>${SLIDE_CSS}</style>
<div data-cid="s3-root" class="root">
  <p data-cid="s3-kicker" class="kicker">The trade-off</p>
  <h2 data-cid="s3-title" class="h2">We stop three things so we can do two well</h2>
  <div data-cid="s3-stop" class="col" style="left:80px">
    <p data-cid="s3-stop-h" class="colhead">We stop</p>
    <p data-cid="s3-i1" class="item">Pop-up stalls outside the city</p>
    <p data-cid="s3-i2" class="item">Custom cakes under two weeks out</p>
    <p data-cid="s3-i3" class="item">Weekend delivery to offices</p>
  </div>
  <div data-cid="s3-start" class="col" style="left:680px">
    <p data-cid="s3-start-h" class="colhead">We start</p>
    <p data-cid="s3-i4" class="item">Wholesale contracts of twelve months</p>
    <p data-cid="s3-i5" class="item">One production kitchen for all shops</p>
  </div>
  <div data-cid="s3-foot" class="foot"><span data-cid="s3-f1">Harbour Lane Studio</span><span data-cid="s3-f2">3 / 5</span></div>
</div>`,
    },
    {
      name: 'Targets',
      kind: 'slide',
      w: 1280,
      h: 720,
      html: `<style>${SLIDE_CSS}</style>
<div data-cid="s4-root" class="root">
  <p data-cid="s4-kicker" class="kicker">Targets by quarter</p>
  <div data-cid="s4-tbl" class="tbl">
    <div data-cid="s4-head" class="hrow"><span data-cid="s4-h1" class="c1">Quarter</span><span data-cid="s4-h2" class="c2">Wholesale accounts</span><span data-cid="s4-h3" class="c3">Revenue, $k</span></div>
    <div data-cid="s4-r1" class="tr"><span data-cid="s4-r1a" class="c1">Q1 2027</span><span data-cid="s4-r1b" class="c2">45</span><span data-cid="s4-r1c" class="c3">612</span></div>
    <div data-cid="s4-r2" class="tr"><span data-cid="s4-r2a" class="c1">Q2 2027</span><span data-cid="s4-r2b" class="c2">52</span><span data-cid="s4-r2c" class="c3">688</span></div>
    <div data-cid="s4-r3" class="tr"><span data-cid="s4-r3a" class="c1">Q3 2027</span><span data-cid="s4-r3b" class="c2">58</span><span data-cid="s4-r3c" class="c3">731</span></div>
    <div data-cid="s4-r4" class="tr"><span data-cid="s4-r4a" class="c1">Q4 2027</span><span data-cid="s4-r4b" class="c2">64</span><span data-cid="s4-r4c" class="c3">804</span></div>
  </div>
  <div data-cid="s4-foot" class="foot"><span data-cid="s4-f1">Harbour Lane Studio</span><span data-cid="s4-f2">4 / 5</span></div>
</div>`,
    },
    {
      name: 'Decision',
      kind: 'slide',
      w: 1280,
      h: 720,
      html: `<style>${SLIDE_CSS}</style>
<div data-cid="s5-root" class="root" style="color:var(--colour-paper)">
  <div data-cid="s5-band" class="close"></div>
  <p data-cid="s5-kicker" class="kicker" style="color:var(--colour-paper)">The decision</p>
  <p data-cid="s5-quote" class="quote">Approve the twelve-month contracts by 12 March.</p>
  <div data-cid="s5-steps" class="steps">
    <p data-cid="s5-st1" class="step"><span data-cid="s5-n1" class="n">1</span><span data-cid="s5-t1">Sign the first two wholesale contracts</span></p>
    <p data-cid="s5-st2" class="step"><span data-cid="s5-n2" class="n">2</span><span data-cid="s5-t2">Move production into the tram shed by June</span></p>
    <p data-cid="s5-st3" class="step"><span data-cid="s5-n3" class="n">3</span><span data-cid="s5-t3">Report margin to the board each quarter</span></p>
  </div>
  <div data-cid="s5-foot" class="foot" style="color:var(--colour-paper);border-top:2px solid var(--colour-paper)"><span data-cid="s5-f1">Harbour Lane Studio</span><span data-cid="s5-f2">5 / 5</span></div>
</div>`,
    },
  ],
};
