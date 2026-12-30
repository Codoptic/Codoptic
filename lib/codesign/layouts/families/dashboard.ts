/** Dashboards: 1440 by 900 screens with figures across the top and a chart and table below. */
import { colour, grid, group, px, stack } from '../build';
import { body, col, defineLayout, line, root, withStyle } from './common';

export const DASHBOARD_LAYOUTS = [
  defineLayout({
    id: 'dashboard-overview', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'An overview dashboard: a title, a row of key figures, and a chart with a table beside it.',
    avoidWhen: 'There is no chart to draw from numbers (use dashboard-status), or there are more than four key figures.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The dashboard title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'kpis', required: true, hint: 'Three or four key figures: value up to 10 characters, label up to 36.', max: 10, labelMax: 36, items: [3, 4] },
      { kind: 'chart', name: 'chart', required: true, hint: 'A chart of 3 to 8 points: labels up to 18 characters and numbers.', points: [3, 8] },
      { kind: 'table', name: 'table', required: false, hint: 'A table of 2 to 5 columns and 2 to 5 rows, each cell up to 22 characters.', columns: [2, 5], rows: [2, 5], max: 22 },
    ],
    build(c) {
      const kpis = c.figures('kpis', { role: 'title', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const kpiRow = kpis.length ? group('kpis', grid(`repeat(${kpis.length}, minmax(0, 1fr))`, c.size.gutter), kpis.map((k) => withStyle(k, { padding: px(20), background: colour('surface'), 'border-radius': px(c.theme.radius.md) }))) : undefined;
      return root(c, [
        c.text('title', 'heading'),
        kpiRow,
        line('main', [
          col('chart-col', [c.chart('chart', { id: 'chart', width: 760, height: 330, colours: [colour('chart-1')] })], 0, { flex: '1.5 1 0', 'min-width': '0' }),
          col('table-col', [c.table('table', { id: 'table' })], 0, { flex: '1 1 0', 'min-width': '0' }),
        ], c.size.gutter * 2, { 'align-items': 'flex-start', flex: '1 1 auto' }),
      ], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),

  defineLayout({
    id: 'dashboard-status', family: 'dashboard', sizes: ['screen'], defaultSize: 'screen', density: 'dense',
    purpose: 'A status dashboard: a title, two to four figures and a list of alerts beside a table of what is affected.',
    avoidWhen: 'There are no alerts or status items to show (use dashboard-overview), or there are more than four alerts.',
    slots: [
      { kind: 'text', name: 'title', required: true, hint: 'The dashboard title, up to 50 characters.', max: 50, role: 'heading' },
      { kind: 'figure', name: 'kpis', required: true, hint: 'Two to four figures: value up to 10 characters, label up to 36.', max: 10, labelMax: 36, items: [2, 4] },
      { kind: 'list', name: 'alerts', required: true, hint: 'Two to four alerts, up to 90 characters each.', max: 90, items: [2, 4] },
      { kind: 'table', name: 'table', required: false, hint: 'A table of 2 to 4 columns and 2 to 5 rows, each cell up to 22 characters.', columns: [2, 4], rows: [2, 5], max: 22 },
    ],
    build(c) {
      const kpis = c.figures('kpis', { role: 'title', labelRole: 'small', colour: colour('ink'), labelColour: colour('muted') });
      const kpiRow = kpis.length ? group('kpis', grid(`repeat(${kpis.length}, minmax(0, 1fr))`, c.size.gutter), kpis) : undefined;
      const alerts = c.list('alerts', 'body', { colour: colour('ink') });
      const alertList = alerts.length ? group('alerts', stack(0), alerts.map((a, i) => group(`alert-${i}`, { padding: `${px(16)} 0`, 'border-bottom': `${c.theme.weight.hairline}px solid ${colour('line')}` }, [a]))) : undefined;
      return root(c, [
        c.text('title', 'heading'),
        kpiRow,
        line('main', [
          col('alerts-col', [alertList], 0, { flex: '1 1 0', 'min-width': '0' }),
          col('table-col', [c.table('table', { id: 'table' })], 0, { flex: '1.4 1 0', 'min-width': '0' }),
        ], c.size.gutter * 2, { 'align-items': 'flex-start', flex: '1 1 auto' }),
      ], { justify: 'flex-start', gap: c.size.gutter * 1.5 });
    },
  }),
];
