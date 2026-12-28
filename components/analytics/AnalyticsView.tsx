'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Bot, CalendarDays, ChartColumn, Cpu, FileJson, FileSpreadsheet, Globe, ListTree, Shapes, User, type LucideIcon } from 'lucide-react';
import type { BudgetSettings, BudgetUse, UsageReport } from '@/lib/analytics/types';
import { agentName, type AgentId } from '@/lib/agents/outside/types';
import { ErrorLine, IconButton, Segmented, Tooltip } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { AgentRow } from './AgentRow';
import { Answers } from './Answers';
import { AnalyticsStage } from './AnalyticsStage';
import { AnalyticsTable } from './AnalyticsTable';
import { DailyBars, ModelLines, type GroupBy } from './AnalyticsCharts';
import { DayBreakdown } from './DayBreakdown';
import { HeatGrid } from './HeatGrid';
import { Limits } from './Limits';
import { OtherAgents } from './OtherAgents';
import { ThemePicker } from './ThemePicker';
import { DEFAULT_THEME_ID, themeById } from './themes';
import { formatInt, fromFirstUse } from './grid';
import { useJson } from './useJson';
import { buildSampleReport } from './sample';

/**
 * The Analytics page and the phone's Analytics row. Both read the same report; only the routes and the layout differ. The order is the
 * answer first: today, this week and the last 30 days; the limits; the day-by-day chart, where a tap shows that day's breakdown; the
 * exact table; then the other agents and the optional picture. Every figure comes from a report, never from a picture.
 */

const THEME_KEY = 'codoptic.analytics.theme';
const RANGES = [
  { id: '7', label: '7 days', word: 'the last 7 days' },
  { id: '30', label: '30 days', word: 'the last 30 days' },
  { id: '90', label: '90 days', word: 'the last 90 days' },
  { id: '365', label: 'Year', word: 'the last year' },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

const GROUPS: Array<{ id: GroupBy; label: string; icon: LucideIcon }> = [
  { id: 'kind', label: 'Kind', icon: Shapes },
  { id: 'model', label: 'Model', icon: Cpu },
  { id: 'agent', label: 'Agent', icon: Bot },
];

/** Bars show each day's total by group; the calendar shows the same days as one square each, for a year at a glance. */
type ChartView = 'bars' | 'calendar';

/** What the page itself shows. The phone page sets its own theme, and the desktop's setting drew dark pictures on its light page. */
const pageIsDark = () => document.documentElement.dataset.theme !== 'light';
function watchPage(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

interface BudgetsView {
  settings: BudgetSettings;
  uses: BudgetUse[];
}

export interface AnalyticsViewProps {
  /** The usage route for this layout: the desktop route, or the phone's. */
  endpoint?: string;
  budgetsEndpoint?: string;
  sourcesEndpoint?: string;
  phone?: boolean;
}

export function AnalyticsView({
  endpoint = '/api/analytics/usage',
  budgetsEndpoint = '/api/analytics/budgets',
  sourcesEndpoint = '/api/analytics/sources',
  phone = false,
}: AnalyticsViewProps) {
  const dark = useSyncExternalStore(watchPage, pageIsDark, () => true);
  const [range, setRange] = useState<RangeId>('365');
  const [group, setGroup] = useState<GroupBy>('kind');
  const [model, setModel] = useState('');
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  // Every agent on this Mac, or only what Codoptic ran. Offered once another agent's log is counted.
  const [scope, setScope] = useState<'all' | 'own'>('all');
  const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
  const [reduced, setReduced] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // The chart view the person picked; until they pick, the year is a calendar and every other range is bars.
  const [viewPick, setViewPick] = useState<ChartView | null>(null);
  const view: ChartView = viewPick ?? (range === '365' ? 'calendar' : 'bars');
  const [now, setNow] = useState(() => Date.now());
  const [sample, setSample] = useState(false);

  // Kept per browser; read after mount so the server and the browser draw the same first frame.
  useEffect(() => {
    setThemeId(window.localStorage.getItem(THEME_KEY) ?? DEFAULT_THEME_ID);
    setReduced(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
    // The fixture is for development only: `?sample=1` shows it in place of the routes.
    setSample(process.env.NODE_ENV === 'development' && new URLSearchParams(window.location.search).get('sample') === '1');
  }, []);

  // Resets are counted down in words, so the limits are read again each minute.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const chooseTheme = (id: string) => {
    setThemeId(id);
    try {
      window.localStorage.setItem(THEME_KEY, id);
    } catch {
      // A browser that refuses storage still shows the chosen theme for this visit.
    }
  };

  const query = (days: number, forAgent: string = agent) => {
    const q = new URLSearchParams({ days: String(days) });
    if (model) q.set('model', model);
    if (forAgent) q.set('agent', forAgent);
    if (project) q.set('project', project);
    if (scope === 'own') q.set('scope', 'own');
    return q.toString();
  };
  const rangeUrl = sample ? null : `${endpoint}?${query(Number(range))}`;
  const headlineUrl = sample || range === '365' ? null : `${endpoint}?${query(365)}`;
  const rangeRead = useJson<UsageReport>(rangeUrl, 'The usage');
  const headlineRead = useJson<UsageReport>(headlineUrl, 'The usage');
  // The "who used what" row keeps every agent's share while the page shows one of them, so it is read without that filter.
  const rowRead = useJson<UsageReport>(sample || !agent ? null : `${endpoint}?${query(Number(range), '')}`, 'The usage');
  const budgetRead = useJson<BudgetsView>(sample ? null : budgetsEndpoint, 'The limits');

  const sampleReport = useMemo(() => (sample ? buildSampleReport({ days: Number(range) }) : null), [sample, range]);
  const report = sampleReport ?? rangeRead.data;
  const sampleHeadline = useMemo(() => (sample ? buildSampleReport({ days: 365 }) : null), [sample]);
  const headline = sampleHeadline ?? (range === '365' ? report : headlineRead.data);
  const error = rangeRead.error;
  const loading = !report && !error;

  const theme = themeById(themeId);
  const rangeWord = RANGES.find((r) => r.id === range)?.word ?? 'the period';
  const exportQuery = query(Number(range));
  const used = useMemo(() => report && fromFirstUse(report), [report]);
  const chartReport = used ?? report;
  const filterClass = `flex min-w-0 flex-col gap-1 text-sm font-medium text-ink-200 ${phone ? '[&>select]:w-full' : 'max-md:[&>select]:w-full'}`;
  const choiceLabel = (name: string) => <span className={phone ? 'sr-only' : ''}>{name}</span>;

  // The day the breakdown shows: the one picked, else the latest day in the range.
  const breakdownDay = report && (report.days.find((d) => d.day === selectedDay) ?? report.days[report.days.length - 1]);
  const chartIndex = chartReport && selectedDay !== null ? chartReport.days.findIndex((d) => d.day === selectedDay) : -1;
  const pickIndex = (index: number | null) => {
    if (!chartReport) return;
    setSelectedDay(index === null ? null : (chartReport.days[index]?.day ?? null));
  };

  const page = (
    <div className={`flex flex-col gap-5 [&>*]:shrink-0 ${phone ? '' : 'mx-auto w-full max-w-[1100px] p-4 md:p-6'}`}>
      {!phone && (
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-ink-100">Analytics</h1>
            <p className="text-sm text-ink-300">How much you and your agents used, and when.</p>
          </div>
          <div className="flex items-center gap-2">
            <Tooltip text="Download the rows as a spreadsheet file">
              <a aria-label="Download the rows as a spreadsheet file" href={`/api/analytics/usage/export?format=csv&${exportQuery}`} download className="ui-target inline-flex h-9 w-9 items-center justify-center rounded-md border border-ink-600 text-ink-200 hover:bg-ink-800">
                <FileSpreadsheet size={18} strokeWidth={1.9} aria-hidden />
              </a>
            </Tooltip>
            <Tooltip text="Download the rows as a JSON file">
              <a aria-label="Download the rows as a JSON file" href={`/api/analytics/usage/export?format=json&${exportQuery}`} download className="ui-target inline-flex h-9 w-9 items-center justify-center rounded-md border border-ink-600 text-ink-200 hover:bg-ink-800">
                <FileJson size={18} strokeWidth={1.9} aria-hidden />
              </a>
            </Tooltip>
          </div>
        </header>
      )}

      <div className={phone ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-end md:gap-x-3 md:gap-y-2'}>
        <div className={`flex flex-wrap items-center gap-2 ${phone ? 'col-span-2' : 'col-span-2 md:basis-full'}`}>
          <Segmented label="Range" value={range} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} onChange={setRange} />
          {report?.elsewhere || scope === 'own' ? (
            <Segmented label="Counted" value={scope} options={[{ id: 'all', label: 'All agents', icon: Globe }, { id: 'own', label: 'Codoptic only', icon: User }]} onChange={(next) => { setScope(next); setAgent(''); setModel(''); setProject(''); }} />
          ) : null}
        </div>
        <label className={`${filterClass} ${phone ? 'col-span-2' : 'col-span-2 md:w-44'}`}>
          {choiceLabel('Model')}
          <select className={`${field} h-11`} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">All models</option>
            {(report?.choices.models ?? []).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className={`${filterClass} ${phone ? '' : 'md:w-44'}`}>
          {choiceLabel('Agent')}
          <select className={`${field} h-11`} value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All agents</option>
            {(report?.choices.agents ?? []).map((a: AgentId) => (
              <option key={a} value={a}>
                {agentName(a)}
              </option>
            ))}
          </select>
        </label>
        <label className={`${filterClass} ${phone ? '' : 'md:w-44'}`}>
          {choiceLabel('Project')}
          <select className={`${field} h-11`} value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">All projects</option>
            {(report?.choices.projects ?? []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? <ErrorLine message={error} onRetry={rangeRead.retry} /> : null}
      {loading ? <p className="text-sm text-ink-300">Loading the usage…</p> : null}

      {report && headline ? <Answers report={headline} /> : null}
      {report ? <AgentRow report={(agent && rowRead.data) || report} value={agent} dark={dark} onChange={setAgent} /> : null}

      {report && budgetRead.data ? <Limits settings={budgetRead.data.settings} uses={budgetRead.data.uses} now={now} /> : null}
      {budgetRead.error ? <ErrorLine message={budgetRead.error} onRetry={budgetRead.retry} /> : null}

      {report && chartReport ? (
        <section aria-labelledby="analytics-bars" className="flex flex-col gap-4 rounded-lg border border-ink-700 bg-ink-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="analytics-bars" className="text-base font-semibold text-ink-100">
              Daily use, {rangeWord}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {view === 'bars' ? <Segmented label="Group by" value={group} options={GROUPS} onChange={setGroup} /> : null}
              <div role="group" aria-label="Chart type" className="flex gap-1">
                <IconButton icon={ChartColumn} label="Show as bars" tip="Bars" pressed={view === 'bars'} onClick={() => setViewPick('bars')} />
                <IconButton icon={CalendarDays} label="Show as a calendar" tip="Calendar" pressed={view === 'calendar'} onClick={() => setViewPick('calendar')} />
              </div>
            </div>
          </div>
          {view === 'calendar' ? (
            <HeatGrid key={range} days={report.days} selected={selectedDay} onSelect={setSelectedDay} />
          ) : (
            <DailyBars report={chartReport} by={group} dark={dark} chart={theme.chart} selected={chartIndex >= 0 ? chartIndex : null} onSelect={pickIndex} />
          )}
          <ModelLines report={chartReport} dark={dark} chart={theme.chart} selected={chartIndex >= 0 ? chartIndex : null} onSelect={pickIndex} />
          {breakdownDay ? <DayBreakdown report={report} day={breakdownDay} /> : null}
          {report.totals.estimatedShare > 0 ? (
            <p className="text-sm text-warn">Estimated: {report.totals.estimatedShare < 0.01 ? 'less than 1' : `about ${Math.round(report.totals.estimatedShare * 100)}`}% of these tokens were counted from the text, not reported by the provider.</p>
          ) : null}
          {report.totals.usd > 0 ? <p className="text-sm text-ink-200">Cost: ${report.totals.usd.toFixed(2)}, for providers paid by use only.</p> : null}
          {report.tools.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold text-ink-200">Tools called</h3>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-300">
                {report.tools.map((t) => (
                  <li key={t.tool} className="tabular-nums">
                    {t.tool}: {formatInt(t.calls)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {report.totals.tokens === 0 ? <p className="rounded-md bg-ink-850 px-3 py-2 text-sm text-ink-200">Nothing used in {rangeWord} yet. The figures fill in as you work.</p> : null}
        </section>
      ) : null}

      {report ? (
        <section aria-labelledby="analytics-table" className="flex flex-col gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
          <div className="flex items-center gap-2">
            <ListTree size={18} strokeWidth={1.9} aria-hidden className="text-accent" />
            <h2 id="analytics-table" className="text-base font-semibold text-ink-100">
              Every figure, by day
            </h2>
          </div>
          <AnalyticsTable report={report} />
        </section>
      ) : null}

      <OtherAgents endpoint={sourcesEndpoint} days={Number(range)} writable={!phone} />

      {report ? (
        <section aria-labelledby="analytics-picture" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="analytics-picture" className="text-base font-semibold text-ink-100">
              Picture
            </h2>
            <p className="text-[13px] leading-5 text-ink-300">Optional. Every figure in it is also in the chart and the table.</p>
          </div>
          <ThemePicker report={report} dark={dark} value={theme.id} onChange={chooseTheme} />
          <AnalyticsStage key={theme.id} report={report} theme={theme} dark={dark} phone={phone} reduced={reduced} rangeWord={rangeWord} />
        </section>
      ) : null}
    </div>
  );
  // On the phone the screen around this scrolls. On the Mac the page scrolls itself: its parent clips what does not fit.
  return phone ? page : <div className="h-full min-h-0 overflow-y-auto">{page}</div>;
}
