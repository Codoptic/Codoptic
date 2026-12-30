/**
 * Dashboards: 1440 by 900 screens. Each has a title, a row of key figures on cards, charts with axes, and a table.
 * The overview shows the whole picture; the metric layout takes one number and goes into it in depth.
 */
import { colour, grid, group, px } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { trendChart } from '../chart-web';
import { col, defineLayout, line, root, withStyle } from './common';

const card = (c: BuildCtx, extra: Record<string, string> = {}) => ({
  display: 'flex', 'flex-direction': 'column', gap: px(16), background: colour('surface'), 'border-radius': px(c.theme.radius.md),
  padding: px(20), 'min-width': '0', 'box-sizing': 'border-box', ...extra,
});

export const DASHBOARD_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'dashboard-overview', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'An overview dashboard: a title, four key figures, a large line chart with its second series, a bar chart beside it, and a table.',
    avoidWhen: 'There is no series of numbers to chart (use dashboard-status), or there are more than four key figures.',
    slots: [
      { kind: 'text', name: 'dash_title', required: true, hint: 'The dashboard title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'dash_kpis', required: true, hint: 'Four key figures: value up to 10 characters, label up to 36.', max: 10, labelMax: 36, items: [4, 4] },
      { kind: 'chart', name: 'dash_trend', required: true, hint: 'A line chart of 6 to 12 points, with a second series. Labels up to 18 characters; the unit is a short symbol.', points: [6, 12] },
      { kind: 'chart', name: 'dash_bars', required: false, hint: 'A bar chart of 4 to 8 points, labels up to 18 characters.', points: [4, 8] },
      { kind: 'table', name: 'dash_table', required: false, hint: 'A table of 3 to 4 columns and 3 to 5 rows, each cell up to 24 characters.', columns: [3, 4], rows: [3, 5], max: 24 },
    ],
    build(c) {
      const kpis = c.figures('dash_kpis', { role: 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const kpiRow = group('kpis', grid('repeat(4, minmax(0, 1fr))', 24), kpis.map((k, i) => withStyle(k, card(c)) as DesignElement));
      const trendEl = c.has('dash_trend') ? trendChart('dash-trend', c.content['dash_trend'] as never, c.theme, c.size, { width: 600, height: 170 }) : undefined;
      const bars = c.has('dash_bars') ? trendChart('dash-bars', c.content['dash_bars'] as never, c.theme, c.size, { width: 270, height: 140 }) : undefined;
      const table = c.table('dash_table', { id: 'dash-table' });
      return root(c, [
        c.text('dash_title', 'heading'),
        kpiRow,
        line('charts', [
          group('trend-card', card(c, { flex: '1.7 1 0' }), [trendEl]),
          group('bars-card', card(c, { flex: '1 1 0' }), [bars]),
        ], 24, { 'align-items': 'stretch', flex: '1 1 auto' }),
        table ? group('table-card', card(c), [table]) : undefined,
      ], { pad: [40, 96], justify: 'flex-start', gap: 24 });
    },
  }),

  defineLayout({
    id: 'dashboard-metric', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'open',
    purpose: 'One metric in depth: its title, its current value, a large line chart of it over time with a comparison series, and a short note.',
    avoidWhen: 'The screen shows several metrics at once (use dashboard-overview), or there is no series to chart.',
    slots: [
      { kind: 'text', name: 'metric_title', required: true, hint: 'The name of the metric, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'metric_now', required: true, hint: 'The current value: value up to 10 characters, label up to 36 (for example the period).', max: 10, labelMax: 36 },
      { kind: 'chart', name: 'metric_trend', required: true, hint: 'A line chart of 6 to 12 points, with a comparison series. Labels up to 18 characters; the unit is a short symbol.', points: [6, 12] },
      { kind: 'text', name: 'metric_note', required: false, hint: 'A short note on what the chart shows, up to 160 characters.', max: 160, role: 'body' },
    ],
    build(c) {
      const now = c.figures('metric_now', { role: 'title', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const nowCard = group('metric-now', card(c, { flex: '0 0 300px' }), now);
      const note = c.text('metric_note', 'body', { colour: colour('muted') });
      const trendEl = trendChart('metric-trend', c.content['metric_trend'] as never, c.theme, c.size, { width: 780, height: 340 });
      return root(c, [
        c.text('metric_title', 'heading'),
        line('metric-body', [
          col('metric-side', [nowCard, note], 16, { flex: '0 0 300px' }),
          group('metric-chart-card', card(c, { flex: '1 1 0' }), [trendEl]),
        ], 24, { 'align-items': 'stretch', flex: '1 1 auto' }),
      ], { pad: [40, 96], justify: 'flex-start', gap: 24 });
    },
  }),
];
