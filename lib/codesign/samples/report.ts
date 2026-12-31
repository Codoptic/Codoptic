/** Sample 5: a one-page report for a fictional studio, Warm print look, A4 at 794 by 1123. */
import type { SampleDesign } from './types';

const CSS = `
.page{width:794px;height:1123px;background:var(--colour-paper);color:var(--colour-ink);font-family:var(--font-body);box-sizing:border-box;padding:64px 72px;position:relative;overflow:hidden}
.kick{font-size:12px;line-height:16px;letter-spacing:2px;text-transform:uppercase;color:var(--colour-accent);margin:0}
.title{font-family:var(--font-display);font-size:38px;line-height:44px;font-weight:400;margin:14px 0 0}
.by{font-size:12px;line-height:18px;color:var(--colour-muted);margin:12px 0 0;padding-bottom:18px;border-bottom:1px solid var(--colour-ink)}
.lead{font-family:var(--font-display);font-size:19px;line-height:30px;margin:28px 0 0}
.h2{font-family:var(--font-display);font-size:20px;line-height:26px;font-weight:400;margin:28px 0 8px;color:var(--colour-accent)}
.p{font-size:14px;line-height:22px;margin:0 0 10px}
.cols{display:flex;gap:28px;margin-top:6px}
.col{flex:1}
.tbl{margin-top:10px;border-top:1px solid var(--colour-ink)}
.tr{display:flex;padding:8px 0;border-bottom:1px solid var(--colour-muted);font-size:14px;line-height:20px}
.th{font-weight:700}
.a{flex:2}
.b{flex:1;text-align:right}
.cap{font-size:12px;line-height:16px;color:var(--colour-muted);margin:6px 0 0}
.foot{position:absolute;left:72px;right:72px;bottom:48px;font-size:12px;line-height:16px;color:var(--colour-muted);border-top:1px solid var(--colour-ink);padding-top:10px;display:flex;justify-content:space-between}
`;

export const report: SampleDesign = {
  id: 'report',
  title: 'Tidewater one-page report',
  look: 'Warm print',
  boards: [
    {
      name: 'Report',
      kind: 'document',
      w: 794,
      h: 1123,
      html: `<style>${CSS}</style>
<div data-cid="r1-root" class="page">
  <p data-cid="r1-kick" class="kick">Quarterly note · Q4 2026</p>
  <h1 data-cid="r1-title" class="title">Where the bread money went, and where it should go next</h1>
  <p data-cid="r1-by" class="by">Prepared for the board by the finance lead · 9 March 2027</p>
  <p data-cid="r1-lead" class="lead">Sales rose 18 per cent in the last quarter. Most of the growth came from wholesale, and most of the cost came from the two city shops. The board is asked to approve a change in where we bake.</p>
  <h2 data-cid="r1-h2a" class="h2">What happened</h2>
  <div data-cid="r1-cols" class="cols">
    <div data-cid="r1-c1" class="col">
      <p data-cid="r1-p1" class="p">Wholesale accounts grew from 33 to 41. Each account orders on a fixed weekly drop, which lets us plan flour and labour a fortnight ahead.</p>
      <p data-cid="r1-p2" class="p">The market stall broke even for the first time. Weekend trade covers its own rent and no longer draws from the shops.</p>
    </div>
    <div data-cid="r1-c2" class="col">
      <p data-cid="r1-p3" class="p">Waste fell by a fifth after the night-bake change. Unsold bread is now sold as day-old at the end of each shop day.</p>
      <p data-cid="r1-p4" class="p">Labour cost per loaf rose slightly, because the night shift is paid a premium. This is included in the margin figures below.</p>
    </div>
  </div>
  <h2 data-cid="r1-h2b" class="h2">The numbers</h2>
  <div data-cid="r1-tbl" class="tbl">
    <div data-cid="r1-th" class="tr th"><span data-cid="r1-th1" class="a">Measure</span><span data-cid="r1-th2" class="b">Q3 2026</span><span data-cid="r1-th3" class="b">Q4 2026</span></div>
    <div data-cid="r1-tr1" class="tr"><span data-cid="r1-tr1a" class="a">Revenue, $k</span><span data-cid="r1-tr1b" class="b">412</span><span data-cid="r1-tr1c" class="b">488</span></div>
    <div data-cid="r1-tr2" class="tr"><span data-cid="r1-tr2a" class="a">Wholesale accounts</span><span data-cid="r1-tr2b" class="b">33</span><span data-cid="r1-tr2c" class="b">41</span></div>
    <div data-cid="r1-tr3" class="tr"><span data-cid="r1-tr3a" class="a">Waste, share of bake</span><span data-cid="r1-tr3b" class="b">9.4%</span><span data-cid="r1-tr3c" class="b">7.5%</span></div>
    <div data-cid="r1-tr4" class="tr"><span data-cid="r1-tr4a" class="a">Gross margin</span><span data-cid="r1-tr4b" class="b">57.4%</span><span data-cid="r1-tr4c" class="b">59.1%</span></div>
  </div>
  <p data-cid="r1-cap" class="cap">Figures are unaudited and come from the management accounts. Gross margin is after bread waste and packaging.</p>
  <h2 data-cid="r1-h2c" class="h2">The decision</h2>
  <p data-cid="r1-p5" class="p">Move night baking from the two city shops into the tram shed kitchen from June. The board is asked to approve the move and the twelve-month wholesale terms, and to review the margin at the next meeting.</p>
  <div data-cid="r1-foot" class="foot"><span data-cid="r1-f1">Tidewater Studio, internal</span><span data-cid="r1-f2">Page 1 of 1</span></div>
</div>`,
    },
  ],
};
