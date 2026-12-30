/**
 * Draws a chart as SVG in the theme's colours, then as a PNG for Word, which cannot hold a native chart here.
 * Values are labelled on the bars so the picture reads without its table.
 */
import { Resvg } from '@resvg/resvg-js';
import type { Block } from './model';
import type { Theme } from './themes';

type ChartBlock = Extract<Block, { type: 'chart' }>;

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function chartSvg(block: ChartBlock, theme: Theme, width = 900, height = 520): string {
  const { ink, muted, accent, rule, page, surface } = theme.colors;
  const font = theme.fonts.body;
  const pad = { l: 90, r: 30, t: block.title ? 70 : 30, b: 70 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const palette = [accent, muted, rule, ink];
  const all = block.series.flatMap((s) => s.values);
  const max = Math.max(1, ...all);
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / nice) * nice;
  const fmt = (n: number) => n.toLocaleString('en-AU', { maximumFractionDigits: 2 });
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  out.push(`<rect width="${width}" height="${height}" fill="${page}"/>`);
  if (block.title) out.push(`<text x="${pad.l}" y="40" font-family="${esc(font)}" font-size="26" font-weight="bold" fill="${ink}">${esc(block.title)}</text>`);
  if (block.kind === 'pie') {
    const values = block.series[0]?.values ?? [];
    const sum = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const cx = pad.l + plotW / 3, cy = pad.t + plotH / 2, r = Math.min(plotW / 3, plotH / 2) - 10;
    let angle = -Math.PI / 2;
    values.forEach((v, i) => {
      const sweep = (Math.max(0, v) / sum) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep), y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      out.push(`<path d="M${cx},${cy} L${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 ${large} 1 ${x2.toFixed(1)},${y2.toFixed(1)} Z" fill="${palette[i % palette.length]}"/>`);
      const label = block.categories[i] ?? '';
      const lx = pad.l + plotW * 0.66, ly = pad.t + 40 + i * 44;
      out.push(`<rect x="${lx}" y="${ly - 16}" width="18" height="18" fill="${palette[i % palette.length]}"/>`);
      out.push(`<text x="${lx + 28}" y="${ly}" font-family="${esc(font)}" font-size="20" fill="${ink}">${esc(label)}: ${esc(fmt(values[i] ?? 0))} (${Math.round(((values[i] ?? 0) / sum) * 100)}%)</text>`);
      angle += sweep;
    });
  } else {
    for (let g = 0; g <= 4; g++) {
      const y = pad.t + plotH - (plotH * g) / 4;
      out.push(`<line x1="${pad.l}" x2="${width - pad.r}" y1="${y}" y2="${y}" stroke="${g === 0 ? ink : rule}" stroke-width="${g === 0 ? 1.5 : 1}"/>`);
      out.push(`<text x="${pad.l - 12}" y="${y + 6}" text-anchor="end" font-family="${esc(font)}" font-size="16" fill="${muted}">${esc(fmt((top * g) / 4))}</text>`);
    }
    const n = block.categories.length;
    const groupW = plotW / Math.max(1, n);
    const seriesN = block.series.length;
    const barW = Math.min(90, (groupW * 0.7) / seriesN);
    block.categories.forEach((cat, ci) => {
      const gx = pad.l + ci * groupW;
      if (block.kind === 'bar') {
        block.series.forEach((s, si) => {
          const v = s.values[ci] ?? 0;
          const h = (v / top) * plotH;
          const x = gx + groupW / 2 - (barW * seriesN) / 2 + si * barW;
          const y = pad.t + plotH - h;
          out.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${palette[si % palette.length]}"/>`);
          out.push(`<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" font-family="${esc(font)}" font-size="16" fill="${ink}">${esc(fmt(v))}</text>`);
        });
      }
      out.push(`<text x="${(gx + groupW / 2).toFixed(1)}" y="${height - 28}" text-anchor="middle" font-family="${esc(font)}" font-size="18" fill="${muted}">${esc(cat)}</text>`);
    });
    if (block.kind === 'line') {
      block.series.forEach((s, si) => {
        const pts = s.values.map((v, ci) => `${(pad.l + ci * groupW + groupW / 2).toFixed(1)},${(pad.t + plotH - (v / top) * plotH).toFixed(1)}`);
        out.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${palette[si % palette.length]}" stroke-width="4"/>`);
      });
    }
    if (seriesN > 1) {
      block.series.forEach((s, si) => {
        out.push(`<rect x="${pad.l + si * 200}" y="${height - 12}" width="14" height="14" fill="${palette[si % palette.length]}"/>`);
        out.push(`<text x="${pad.l + si * 200 + 22}" y="${height - 0}" font-family="${esc(font)}" font-size="16" fill="${ink}">${esc(s.name)}</text>`);
      });
    }
  }
  out.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="none" stroke="${surface}" stroke-width="0"/>`);
  out.push('</svg>');
  return out.join('');
}

/** The chart as a PNG at a crisp width. Returns the bytes and the pixel size. */
export function chartPng(block: ChartBlock, theme: Theme, width = 1800): { data: Buffer; width: number; height: number } {
  const svg = chartSvg(block, theme);
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: width } });
  const rendered = resvg.render();
  return { data: Buffer.from(rendered.asPng()), width: rendered.width, height: rendered.height };
}
