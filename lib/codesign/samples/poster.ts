/** Sample 4: an A-size style poster for a fictional night market, Bold block look, 1200 by 1700. */
import type { SampleDesign } from './types';

const CSS = `
.root{width:1200px;height:1700px;background:var(--colour-paper);color:var(--colour-ink);font-family:var(--font-body);position:relative;overflow:hidden;box-sizing:border-box}
.block{position:absolute;left:0;top:0;width:1200px;height:760px;background:var(--colour-accent)}
.kick{position:absolute;left:72px;top:72px;font-size:28px;line-height:34px;font-weight:700;letter-spacing:4px;text-transform:uppercase;margin:0}
.head{position:absolute;left:72px;top:150px;width:1056px;height:520px;font-family:var(--font-display);font-size:150px;line-height:150px;font-weight:700;margin:0;color:var(--colour-ink)}
.sub{position:absolute;left:72px;top:800px;width:1000px;font-size:44px;line-height:54px;margin:0}
.date{position:absolute;left:72px;top:1000px;width:1056px;height:260px;border-top:8px solid var(--colour-ink)}
.dnum{position:absolute;left:0;top:28px;height:180px;font-family:var(--font-display);font-size:150px;line-height:150px;font-weight:700;margin:0}
.dtxt{position:absolute;left:400px;top:56px;width:650px;font-size:40px;line-height:50px;margin:0}
.facts{position:absolute;left:72px;top:1320px;width:1056px;display:flex;gap:48px}
.fact{flex:1;border-top:4px solid var(--colour-ink);padding-top:20px}
.fk{font-size:22px;line-height:28px;font-weight:700;text-transform:uppercase;letter-spacing:2px;margin:0}
.fv{font-size:36px;line-height:44px;margin:10px 0 0}
.bar{position:absolute;left:0;bottom:0;width:1200px;height:120px;background:var(--colour-ink)}
.barT{position:absolute;left:72px;top:40px;font-size:26px;line-height:36px;font-weight:700;color:var(--colour-paper);margin:0}
.dot{position:absolute;right:72px;top:500px;width:240px;height:240px;border-radius:120px;background:var(--colour-ink)}
`;

export const poster: SampleDesign = {
  id: 'poster',
  title: 'Tidewater night market poster',
  look: 'Bold block',
  boards: [
    {
      name: 'Night market',
      kind: 'poster',
      w: 1200,
      h: 1700,
      html: `<style>${CSS}</style>
<div data-cid="p1-root" class="root">
  <div data-cid="p1-block" class="block"></div>
  <p data-cid="p1-kick" class="kick">Night market</p>
  <h1 data-cid="p1-head" class="head">Bread at midnight.</h1>
  <div data-cid="p1-dot" class="dot"></div>
  <p data-cid="p1-sub" class="sub">Warm loaves, hot coffee and the first bake of the day, in the tram shed.</p>
  <div data-cid="p1-date" class="date">
    <p data-cid="p1-dnum" class="dnum">14</p>
    <p data-cid="p1-dtxt" class="dtxt">Saturday 14 March, from 8pm until the last loaf sells out.</p>
  </div>
  <div data-cid="p1-facts" class="facts">
    <div data-cid="p1-f1" class="fact"><p data-cid="p1-f1k" class="fk">Where</p><p data-cid="p1-f1v" class="fv">Tram shed, Harbour Lane</p></div>
    <div data-cid="p1-f2" class="fact"><p data-cid="p1-f2k" class="fk">Entry</p><p data-cid="p1-f2v" class="fv">Free</p></div>
    <div data-cid="p1-f3" class="fact"><p data-cid="p1-f3k" class="fk">Bring</p><p data-cid="p1-f3v" class="fv">A cup</p></div>
  </div>
  <div data-cid="p1-bar" class="bar"><p data-cid="p1-bart" class="barT">tidewater.example · [PLACEHOLDER: link]</p></div>
</div>`,
    },
  ],
};
