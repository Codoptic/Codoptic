/**
 * Dashboards: 1440 by 900 screens. Each chart fills the panel it sits in and says on its own panel what it shows.
 * Four compositions with different structure: overview (a row of figures over charts and a table), metric (one number in
 * depth), split (a column of figures beside one large chart) and grid (two charts, a table and an alerts list in four panels).
 */
import { colour, grid, group, px } from '../build';
import type { BuildCtx, Layout } from '../types';
import type { DesignElement } from '../../types';
import { trendChart } from '../chart-web';
import { col, defineLayout, line, root, withStyle } from './common';

const card = (c: BuildCtx, extra: Record<string, string> = {}) => ({
  display: 'flex', 'flex-direction': 'column', gap: px(16), background: colour('surface'), 'border-radius': px(c.theme.radius.md),
  padding: px(24), 'min-width': '0', 'min-height': '0', 'box-sizing': 'border-box', ...extra,
});

const FILL = { width: 640, height: 160, fill: true } as const;
/** The overview's charts are shorter, so the chart cards keep their padding (and the x labels clear the card edge) and the table fits the screen. */
const OVERVIEW_FILL = { width: 640, height: 136, fill: true } as const;
/** The overview's charts when no table sits under them: they take the room the screen has left. */
const OVERVIEW_TALL = { width: 640, height: 400, fill: true } as const;

export const DASHBOARD_LAYOUTS: Layout[] = [
  defineLayout({
    id: 'dashboard-overview', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'An overview dashboard: a title, four key figures, a large line chart with its second series, a bar chart beside it, and a table.',
    avoidWhen: 'There is no series of numbers to chart (use dashboard-grid), or there are more than four key figures.',
    slots: [
      { kind: 'text', name: 'dash_title', required: true, hint: 'The dashboard title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'dash_kpis', numeric: true, required: true, hint: 'Four key figures: value up to 10 characters, label up to 36.', max: 10, labelMax: 36, items: [4, 4] },
      { kind: 'chart', name: 'dash_trend', required: true, hint: 'A line chart of 6 to 12 points, with a second series. Give it a title up to 40 characters saying what it shows. Labels up to 18 characters; the unit is a short symbol.', points: [6, 12] },
      { kind: 'chart', name: 'dash_bars', required: false, hint: 'A bar chart of 4 to 8 points, with a title up to 40 characters, labels up to 18 characters.', points: [4, 8] },
      { kind: 'table', name: 'dash_table', required: false, hint: 'A table of 3 to 4 columns and 3 to 5 rows, each cell up to 24 characters.', columns: [3, 4], rows: [3, 5], max: 24 },
    ],
    build(c) {
      const kpis = c.figures('dash_kpis', { role: 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const kpiRow = group('kpis', grid('repeat(4, minmax(0, 1fr))', 24), kpis.map((k) => withStyle(k, card(c)) as DesignElement));
      // The charts take the height the screen has left: a tall pair when there is no table below them, a shorter pair when there is.
      const table = c.table('dash_table', { id: 'dash-table', rowPad: c.size.gutter * 0.4 });
      const chartHeight = table ? OVERVIEW_FILL.height : OVERVIEW_TALL.height;
      const trendEl = c.has('dash_trend') ? trendChart('dash-trend', c.content['dash_trend'] as never, c.theme, c.size, { ...OVERVIEW_FILL, height: chartHeight }) : undefined;
      const bars = c.has('dash_bars') ? trendChart('dash-bars', c.content['dash_bars'] as never, c.theme, c.size, { ...OVERVIEW_FILL, width: 420, height: chartHeight }) : undefined;
      // A card with no chart in it is left out, so the other chart takes the full width.
      const trendCard = group('trend-card', card(c, { flex: bars ? '1.7 1 0' : '1 1 0' }), [trendEl]);
      return root(c, [
        c.text('dash_title', 'heading'),
        kpiRow,
        line('charts', [
          trendCard,
          bars ? group('bars-card', card(c, { flex: '1 1 0' }), [bars]) : undefined,
        ], 24, { 'align-items': 'stretch' }),
        table ? group('table-card', card(c), [table]) : undefined,
      ], { pad: [36, 96], justify: 'flex-start', gap: 20 });
    },
  }),

  defineLayout({
    id: 'dashboard-metric', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'open',
    purpose: 'One metric in depth: its title, its current value, a large line chart of it over time with a comparison series, and a short note.',
    avoidWhen: 'The screen shows several metrics at once (use dashboard-overview), or there is no series to chart.',
    slots: [
      { kind: 'text', name: 'metric_title', required: true, hint: 'The name of the metric, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'metric_now', numeric: true, required: true, hint: 'The current value: value up to 10 characters, label up to 36 (for example the period).', max: 10, labelMax: 36 },
      { kind: 'chart', name: 'metric_trend', required: true, hint: 'A line chart of 6 to 12 points, with a comparison series and a title up to 40 characters. Labels up to 18 characters; the unit is a short symbol.', points: [6, 12] },
      { kind: 'text', name: 'metric_note', required: false, hint: 'A short note on what the chart shows, up to 160 characters.', max: 160, role: 'body' },
    ],
    build(c) {
      const now = c.figures('metric_now', { role: 'hero', labelRole: 'body', colour: colour('ink'), labelColour: colour('muted') });
      const nowCard = group('metric-now', card(c, { flex: '0 0 340px', padding: px(32) }), now);
      const note = c.text('metric_note', 'body', { colour: colour('muted') });
      const trendEl = trendChart('metric-trend', c.content['metric_trend'] as never, c.theme, c.size, { ...FILL, width: 900, height: 560 });
      return root(c, [
        c.text('metric_title', 'heading'),
        line('metric-body', [
          col('metric-side', [nowCard, note], 16, { flex: '0 0 340px' }),
          group('metric-chart-card', card(c, { flex: '1 1 0' }), [trendEl]),
        ], 24, { 'align-items': 'stretch', flex: '1 1 0', 'min-height': '0' }),
      ], { pad: [40, 96], justify: 'flex-start', gap: 24 });
    },
  }),

  defineLayout({
    id: 'dashboard-split', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'A dashboard split down the middle: a column of key figures on the left, one large chart on the right with a table beneath it.',
    avoidWhen: 'The chart is not the centre of the screen (use dashboard-overview), or there are more than four key figures.',
    slots: [
      { kind: 'text', name: 'split_title', required: true, hint: 'The dashboard title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'split_kpis', numeric: true, required: true, hint: 'Three or four key figures: value up to 10 characters, label up to 36.', max: 10, labelMax: 36, items: [3, 4] },
      { kind: 'chart', name: 'split_trend', required: true, hint: 'A line chart of 6 to 12 points, with a second series and a title up to 40 characters. Labels up to 18 characters.', points: [6, 12] },
      { kind: 'table', name: 'split_table', required: false, hint: 'A table of 3 to 4 columns and 3 to 5 rows, each cell up to 24 characters.', columns: [3, 4], rows: [3, 5], max: 24 },
    ],
    build(c) {
      const kpis = c.figures('split_kpis', { role: 'heading', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const side = col('split-side', kpis.map((k) => withStyle(k, { ...card(c), flex: '1 1 0' }) as DesignElement), 16, { flex: '0 0 360px', 'min-height': '0' });
      const trendEl = trendChart('split-trend', c.content['split_trend'] as never, c.theme, c.size, { ...FILL, width: 900, height: 300 });
      const table = c.table('split_table', { id: 'split-table', rowPad: c.size.gutter * 0.4 });
      const main = col('split-main', [
        group('split-trend-card', card(c, { flex: '1 1 0' }), [trendEl]),
        table ? group('split-table-card', card(c), [table]) : undefined,
      ], 20, { flex: '1 1 0', 'min-width': '0', 'min-height': '0' });
      return root(c, [
        c.text('split_title', 'heading'),
        line('split-body', [side, main], 24, { 'align-items': 'stretch', flex: '1 1 0', 'min-height': '0' }),
      ], { pad: [40, 96], justify: 'flex-start', gap: 24 });
    },
  }),

  defineLayout({
    id: 'dashboard-grid', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'A four-panel board: a line chart and a bar chart on top, a table and a list of alerts beneath. Each panel has its own title.',
    avoidWhen: 'The screen has one main number (use dashboard-metric), or there is no table or alert to show.',
    slots: [
      { kind: 'text', name: 'grid_title', required: true, hint: 'The board title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'chart', name: 'grid_trend', required: true, hint: 'A line chart of 6 to 12 points with a title up to 40 characters. Labels up to 18 characters.', points: [6, 12] },
      { kind: 'chart', name: 'grid_bars', required: true, hint: 'A bar chart of 4 to 8 points with a title up to 40 characters. Labels up to 18 characters.', points: [4, 8] },
      { kind: 'table', name: 'grid_table', required: true, hint: 'A table of 3 to 4 columns and 3 to 5 rows, each cell up to 24 characters.', columns: [3, 4], rows: [3, 5], max: 24 },
      { kind: 'list', name: 'grid_alerts', required: false, hint: 'Two to four alerts, up to 90 characters each.', max: 90, items: [2, 4] },
    ],
    build(c) {
      const title = c.text('grid_title', 'heading');
      const trendEl = trendChart('grid-trend', c.content['grid_trend'] as never, c.theme, c.size, { ...FILL, width: 640, height: 240 });
      const barsEl = trendChart('grid-bars', c.content['grid_bars'] as never, c.theme, c.size, { ...FILL, width: 640, height: 240 });
      const table = c.table('grid_table', { id: 'grid-table', rowPad: c.size.gutter * 0.4 });
      const alerts = c.list('grid_alerts', 'body', { colour: colour('ink') });
      const alertCard = alerts.length ? group('grid-alerts-card', card(c), [
        col('grid-alerts', alerts, 12),
      ]) : undefined;
      return root(c, [
        title,
        // Each row is as tall as its panels need, so a short alerts list is not stretched into empty space.
        group('grid-panels', grid('repeat(2, minmax(0, 1fr))', 24, { 'grid-template-rows': 'auto auto', 'align-items': 'start' }), [
          group('grid-trend-card', card(c), [trendEl]),
          group('grid-bars-card', card(c), [barsEl]),
          group('grid-table-card', card(c), [table]),
          alertCard,
        ]),
      ], { pad: [40, 96], justify: 'flex-start', gap: 24 });
    },
  }),
];
