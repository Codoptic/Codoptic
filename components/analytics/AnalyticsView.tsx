'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Download, Table2 } from 'lucide-react';
import type { UsageReport } from '@/lib/analytics/types';
import { agentName, type AgentId } from '@/lib/agents/outside/types';
import { IconButton, Segmented, ErrorLine } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { AnalyticsStage } from './AnalyticsStage';
import { AnalyticsTable } from './AnalyticsTable';
import { DailyBars, ModelLines, type GroupBy } from './AnalyticsCharts';
import { Figures } from './Figures';
import { ThemePicker } from './ThemePicker';
import { DEFAULT_THEME_ID, themeById } from './themes';
import { fromFirstUse } from './grid';
import { buildSampleReport } from './sample';

/**
 * The Analytics page and the phone's Analytics row. Both read the same report; only the endpoint and the layout differ. The number
 * on every figure comes from the report, never from a picture.
 */

const THEME_KEY = 'codoptic.analytics.theme';
const RANGES = [
  { id: '7', label: '7 days', word: 'the last 7 days' },
  { id: '30', label: '30 days', word: 'the last 30 days' },
  { id: '90', label: '90 days', word: 'the last 90 days' },
  { id: '365', label: 'Year', word: 'the last year' },
] as const;
type RangeId = (typeof RANGES)[number]['id'];

const GROUPS: Array<{ id: GroupBy; label: string }> = [
  { id: 'kind', label: 'Kind' },
  { id: 'model', label: 'Model' },
  { id: 'agent', label: 'Agent' },
];

/** What the page itself shows. The phone page sets its own theme, and the desktop's setting drew dark pictures on its light page. */
const pageIsDark = () => document.documentElement.dataset.theme !== 'light';
function watchPage(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

export interface AnalyticsViewProps {
  /** The usage route for this layout: the desktop route, or the phone's. */
  endpoint?: string;
  phone?: boolean;
}

export function AnalyticsView({ endpoint = '/api/analytics/usage', phone = false }: AnalyticsViewProps) {
  const dark = useSyncExternalStore(watchPage, pageIsDark, () => true);
  const [range, setRange] = useState<RangeId>('365');
  const [group, setGroup] = useState<GroupBy>('kind');
  const [model, setModel] = useState('');
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
  const [showTable, setShowTable] = useState(false);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [reduced, setReduced] = useState(false);

  // Kept per browser; read after mount so the server and the browser draw the same first frame.
  useEffect(() => {
    setThemeId(window.localStorage.getItem(THEME_KEY) ?? DEFAULT_THEME_ID);
    setReduced(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
  }, []);

  const chooseTheme = (id: string) => {
    setThemeId(id);
    try {
      window.localStorage.setItem(THEME_KEY, id);
    } catch {
      // A browser that refuses storage still shows the chosen theme for this visit.
    }
  };

  const filters = useMemo(() => {
    const q = new URLSearchParams({ days: range });
    if (model) q.set('model', model);
    if (agent) q.set('agent', agent);
    if (project) q.set('project', project);
    return q;
  }, [range, model, agent, project]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    // The fixture is for development only: `?sample=1` shows it in place of the route.
    const sample = process.env.NODE_ENV === 'development' && new URLSearchParams(window.location.search).get('sample') === '1';
    if (sample) {
      setReport(buildSampleReport({ days: Number(range) }));
      setLoading(false);
      return () => controller.abort();
    }
    fetch(`${endpoint}?${filters.toString()}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`The usage could not be loaded (${res.status}).`);
        return (await res.json()) as UsageReport;
      })
      .then((data) => {
        setReport(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'The usage could not be loaded.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, filters, range, attempt]);

  const theme = themeById(themeId);
  const rangeWord = RANGES.find((r) => r.id === range)?.word ?? 'the period';
  const exportQuery = filters.toString();
  const used = useMemo(() => report && fromFirstUse(report), [report]);
  const filterClass = `flex min-w-0 flex-col gap-1 text-[13px] font-medium text-ink-300 ${phone ? '[&>select]:w-full' : ''}`;
  // Each choice says what it is about ("All models"), so on a phone the picture gets the room of three labels.
  const filterName = (name: string) => <span className={phone ? 'sr-only' : ''}>{name}</span>;

  return (
    <div className={`flex min-h-0 flex-col gap-5 [&>*]:shrink-0 ${phone ? '' : 'mx-auto w-full max-w-[1100px] overflow-y-auto p-4 md:p-6'}`}>
      {!phone && <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink-100">Analytics</h1>
          <p className="text-sm text-ink-300">How much you and your agents used, by day, model and kind.</p>
        </div>
          <div className="flex items-center gap-2">
            <a href={`/api/analytics/usage/export?format=csv&${exportQuery}`} download className="ui-target inline-flex h-9 items-center gap-1.5 rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
              <Download size={16} aria-hidden /> CSV
            </a>
            <a href={`/api/analytics/usage/export?format=json&${exportQuery}`} download className="ui-target inline-flex h-9 items-center gap-1.5 rounded-md border border-ink-600 px-3 text-[13px] text-ink-200 hover:bg-ink-800">
              <Download size={16} aria-hidden /> JSON
            </a>
          </div>
      </header>}

      <div className={phone ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap items-end gap-3'}>
        <Segmented className={phone ? 'col-span-2' : ''} label="Range" value={range} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} onChange={setRange} />
        <label className={`${filterClass} ${phone ? 'col-span-2' : ''}`}>
          {filterName('Model')}
          <select className={`${field} h-9`} value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">All models</option>
            {(report?.choices.models ?? []).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className={filterClass}>
          {filterName('Agent')}
          <select className={`${field} h-9`} value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All agents</option>
            {(report?.choices.agents ?? []).map((a: AgentId) => (
              <option key={a} value={a}>
                {agentName(a)}
              </option>
            ))}
          </select>
        </label>
        <label className={filterClass}>
          {filterName('Project')}
          <select className={`${field} h-9`} value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">All projects</option>
            {(report?.choices.projects ?? []).map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error ? <ErrorLine message={error} onRetry={() => setAttempt((n) => n + 1)} /> : null}

      {!report && loading ? <p className="text-sm text-ink-400">Loading the usage…</p> : null}

      {report ? (
        <>
          <ThemePicker report={report} dark={dark} value={theme.id} onChange={chooseTheme} />
          <AnalyticsStage key={theme.id} report={report} theme={theme} dark={dark} phone={phone} reduced={reduced} rangeWord={rangeWord} />
          <Figures report={report} rangeWord={rangeWord} />
          {report.totals.estimatedShare > 0 ? (
            <p className="text-sm text-warn">Estimated: about {Math.round(report.totals.estimatedShare * 100)}% of these tokens were counted from the text, not reported by the provider.</p>
          ) : null}
          {report.totals.usd > 0 ? <p className="text-sm text-ink-300">Cost: ${report.totals.usd.toFixed(2)}. Shown only for providers paid by use.</p> : null}
          {report.totals.tokens === 0 ? (
            <p className="rounded-md bg-ink-850 px-3 py-2 text-sm text-ink-200">Nothing used in {rangeWord} yet. The picture fills in as you work.</p>
          ) : null}

          <section aria-labelledby="analytics-bars" className="flex flex-col gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="analytics-bars" className="text-base font-semibold text-ink-100">
                Daily use
              </h2>
              <div className="flex items-center gap-2">
                {!showTable && <Segmented label="Group by" value={group} options={GROUPS} onChange={setGroup} />}
                <IconButton icon={Table2} label="Table" tip={showTable ? 'Show the charts' : 'Show every number as a table'} pressed={showTable} onClick={() => setShowTable((v) => !v)} />
              </div>
            </div>
            {showTable ? <AnalyticsTable report={report} /> : (
              <>
                <DailyBars report={used ?? report} by={group} dark={dark} chart={theme.chart} />
                <ModelLines report={used ?? report} dark={dark} chart={theme.chart} />
              </>
            )}
            {report.tools.length > 0 ? (
              <div>
                <h3 className="text-sm font-semibold text-ink-200">Tools called</h3>
                <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-300">
                  {report.tools.map((t) => (
                    <li key={t.tool} className="tabular-nums">
                      {t.tool}: {t.calls}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
