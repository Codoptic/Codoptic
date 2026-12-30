'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { webAddress } from '@/lib/security/webAddress';
import ReactMarkdown, { type Components } from 'react-markdown';
import { AlertTriangle, CheckCircle2, CircleDashed, Copy, Download, HelpCircle, ListChecks, Loader2, MessageSquarePlus, Play, Plus, Printer, Square, Trash2, Wrench, X, XCircle, type LucideIcon } from 'lucide-react';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { Button, ErrorLine, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { useModelSettings } from '@/components/runs/StartForms';
import { exportMarkdown, researchedOn } from '@/lib/research/text';
import { PlanEditor } from './PlanEditor';
import type { Claim, ClaimStatus, Lane, LaneState, ReportStage, ReportStatus, ResearchRecord, ResearchSource } from '@/lib/research/types';

/**
 * One report: the text, its sources beside it (below on a phone), and what each claim's check found. While a run is
 * going it follows the record, and offers stop, add a question and, once done, a follow-up.
 */

const CLAIM: Record<ClaimStatus, { label: string; icon: LucideIcon; tone: string }> = {
  supported: { label: 'Supported', icon: CheckCircle2, tone: 'text-accent-cool' },
  partly: { label: 'Partly', icon: CircleDashed, tone: 'text-warn' },
  repaired: { label: 'Rewritten', icon: Wrench, tone: 'text-accent' },
  not_supported: { label: 'Not supported', icon: XCircle, tone: 'text-danger' },
  contradicted: { label: 'Contradicted', icon: AlertTriangle, tone: 'text-accent-warm' },
  unchecked: { label: 'Not checked', icon: HelpCircle, tone: 'text-ink-400' },
};

const LANE: Record<LaneState, { label: string; icon: LucideIcon; tone: string }> = {
  queued: { label: 'Queued', icon: CircleDashed, tone: 'text-ink-400' },
  running: { label: 'Running', icon: Loader2, tone: 'text-accent' },
  done: { label: 'Done', icon: CheckCircle2, tone: 'text-accent-cool' },
  failed: { label: 'Failed', icon: XCircle, tone: 'text-danger' },
  stopped: { label: 'Stopped', icon: Square, tone: 'text-warn' },
};

const STAGE: Record<ReportStage, string> = {
  planning: 'Making a plan',
  plan_ready: 'The plan waits for you',
  researching: 'Reading sources',
  gaps: 'Checking for gaps',
  writing: 'Writing the report',
  checking: 'Checking each claim',
  done: 'Done',
};

const STATUS: Record<ReportStatus, { label: string; icon: LucideIcon; tone: string }> = {
  running: { label: 'Running', icon: Loader2, tone: 'text-accent' },
  complete: { label: 'Complete', icon: CheckCircle2, tone: 'text-accent-cool' },
  partial: { label: 'Unfinished', icon: AlertTriangle, tone: 'text-warn' },
  failed: { label: 'Failed', icon: XCircle, tone: 'text-danger' },
};

/** Turns [n] citations and {{claim:cN}} tokens into links the renderer can tell apart. */
export function prepareMarkdown(markdown: string): string {
  return markdown.replace(/\{\{claim:(c\d+)\}\}/g, ' [claim](#claim-$1)').replace(/\[(\d+)\](?!\()/g, '[$1](#source-$1)');
}

function sourceStatus(s: ResearchSource): string {
  return s.status === 'read' ? 'Read' : s.status === 'unreadable' ? 'Could not be read' : 'Found, not read';
}

/** The pages read are listed beside the text, so the written list at its end is for the copied and downloaded file only. */
function withoutSources(markdown: string): string {
  const at = markdown.lastIndexOf('\n## Sources\n');
  return at < 0 ? markdown : markdown.slice(0, at);
}

/** "22 of 24 statements confirmed. 1 rewritten, 1 left out." Only what happened is named. */
export function checkLine(check: NonNullable<ResearchRecord['check']>): string {
  const rest = [[check.partly, 'partly confirmed'], [check.repaired, 'rewritten'], [check.contradicted, 'contradicted by a source'], [check.removed, 'left out'], [check.uncited, 'not sourced']].filter(([n]) => Number(n) > 0).map(([n, words]) => `${n} ${words}`);
  return `${check.supported} of ${check.checked} statements confirmed by their source.${rest.length ? ` ${rest.join(', ')}.` : ''}`;
}

/** A title as words: its bold, italic, strike and code are kept, its blocks are flattened, so it can sit inside an h1. */
function InlineTitle({ markdown }: { markdown: string }) {
  return <ReactMarkdown allowedElements={['strong', 'em', 'del', 'code']} unwrapDisallowed>{markdown}</ReactMarkdown>;
}

export function ReportView({ initial }: { initial: ResearchRecord }) {
  const router = useRouter();
  const settings = useModelSettings();
  const [record, setRecord] = useState(initial);
  const [running, setRunning] = useState(initial.status === 'running');
  const [openSource, setOpenSource] = useState<number | null>(null);
  const [openClaim, setOpenClaim] = useState<string | null>(null);
  const [mode, setMode] = useState<'question' | 'followup' | null>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // A failure is an error, not a status note: it keeps the danger tone and stays until the next action.
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = running && record.stage !== 'plan_ready';
  const progress = `${record.stage}:${record.lanes.map((lane) => `${lane.state}:${lane.pagesRead}:${lane.note?.length ?? 0}`).join('|')}:${record.sources.length}:${record.findings.length}:${record.markdown.length}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!working) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [working, progress]);

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/research/${record.id}`, { cache: 'no-store' });
    if (!res.ok) return;
    const json = (await res.json()) as { record: ResearchRecord; running: boolean };
    setRecord(json.record);
    setRunning(json.running && json.record.status === 'running');
  }, [record.id]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  async function act(body: Record<string, unknown>): Promise<{ id?: string } | null> {
    setBusy(true);
    setMessage(null);
    setFailure(null);
    try {
      const res = await fetch(`/api/research/${record.id}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = (await res.json().catch(() => ({}))) as { error?: string; id?: string };
      if (!res.ok) {
        setFailure(json.error ?? 'That did not work. Try again.');
        return null;
      }
      return json;
    } catch {
      setFailure('Could not reach Codoptic. Check that it is running, then try again.');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !mode) return;
    if (mode === 'question') {
      const ok = await act({ action: 'question', question: text });
      if (ok) {
        setDraft('');
        setMode(null);
        setMessage('Added. It is researched beside the others.');
        void refresh();
      }
    } else {
      const ok = await act({ action: 'followup', question: text, ...settings.target(settings.chosen) });
      if (ok?.id) router.push(`/research/${ok.id}`);
    }
  }

  /** Deletes the report after one confirmation. Its sources and text go with it. */
  async function remove() {
    if (!window.confirm('Delete this report? Its sources and text are removed and this cannot be undone.')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/research/${record.id}`, { method: 'DELETE' });
      if (!res.ok) {
        setFailure('That did not work. The report is still there.');
        return;
      }
      router.push('/research');
    } catch {
      setFailure('Could not reach Codoptic. Check that it is running, then try again.');
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (await act({ action: 'stop' })) {
      setMessage('Stopped. What was found is kept.');
      void refresh();
    }
  }

  /** Carries on a report that stopped or failed. Finished questions and their pages are kept. */
  async function carryOn() {
    const ok = await act({ action: 'resume', ...settings.target(settings.chosen) });
    if (ok) {
      setRunning(true);
      setMessage('Carrying on. Questions that finished are not researched again.');
      void refresh();
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportMarkdown(record));
      setFailure(null);
      setMessage('Copied.');
    } catch {
      setFailure('Could not copy. Select the text instead.');
    }
  }

  function download() {
    const blob = new Blob([exportMarkdown(record)], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${record.title.replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'research'}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const readSources = record.sources.filter((s) => s.status === 'read');
  const status = record.stage === 'plan_ready' && running ? { label: 'Check the plan', icon: ListChecks, tone: 'text-warn' } : STATUS[record.status];
  const StatusIcon = status.icon;
  const sourceOf = (n: number) => record.sources.find((s) => s.n === n);
  const quotesFor = (predicate: (f: ResearchRecord['findings'][number]) => boolean) => record.findings.filter(predicate);

  const components: Components = {
    a: ({ href = '', children }) => {
      if (href.startsWith('#source-')) {
        const n = Number(href.slice('#source-'.length));
        return (
          <button
            type="button"
            onClick={() => {
              setOpenSource(n);
              setOpenClaim(null);
            }}
            aria-label={`Source ${n}`}
            className="ml-0.5 inline min-h-0 min-w-0 rounded text-xs text-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2"
          >
            [{n}]
          </button>
        );
      }
      if (href.startsWith('#claim-')) {
        const id = href.slice('#claim-'.length);
        const claim = record.claims.find((c) => c.id === id);
        if (!claim) return null;
        // A confirmed sentence needs no mark: the line at the top says how many were confirmed, and its number opens the quote.
        if (claim.status === 'supported') return null;
        const meta = CLAIM[claim.status];
        const Icon = meta.icon;
        return (
          <button
            type="button"
            onClick={() => {
              setOpenClaim(id);
              setOpenSource(null);
            }}
            aria-label={`${meta.label}: see the evidence`}
            className={`ml-1 inline-flex min-h-7 items-center gap-1 rounded px-1 align-middle text-xs hover:bg-ink-800 ${meta.tone}`}
          >
            <Icon size={14} aria-hidden />
            <span>{meta.label}</span>
          </button>
        );
      }
      return (
        <a href={webAddress(href) ?? undefined} target="_blank" rel="noreferrer noopener" className="break-words text-accent underline-offset-2 hover:underline">
          {children}
        </a>
      );
    },
  };

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
      <article className="min-w-0 flex-1">
        <header className="flex flex-col gap-2 border-b border-ink-700 pb-4">
          <h1 className="text-[22px] font-semibold leading-8 text-ink-100"><InlineTitle markdown={record.title} /></h1>
          {record.title !== record.question ? <MarkdownRenderer markdown={record.question} className="text-sm text-ink-400" contentClassName="text-sm leading-6" asTyped /> : null}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span className={`inline-flex items-center gap-1.5 ${status.tone}`}>
              <StatusIcon size={16} aria-hidden className={record.status === 'running' && record.stage !== 'plan_ready' ? 'animate-spin motion-reduce:animate-none' : undefined} />
              {status.label}
            </span>
            {record.status === 'running' && record.stage !== 'plan_ready' ? <span className="text-ink-400">{STAGE[record.stage]}</span> : null}
            {working && takingAWhile ? <span role="status" className="text-ink-400">The model is taking a while. You can stop it.</span> : null}
            {record.status === 'running' ? null : <span className="text-ink-400">Researched {researchedOn(record.createdAt)}</span>}
            {record.parentId ? (
              <a href={`/research/${record.parentId}`} className="text-accent underline-offset-2 hover:underline">
                Continues an earlier report
              </a>
            ) : null}
          </div>
          {record.check ? (
            <p className="text-sm text-ink-400">
              {checkLine(record.check)}
            </p>
          ) : null}
          <ErrorLine message={record.error ?? failure} />
          <div className="flex flex-wrap items-center gap-1 print:hidden" role="toolbar" aria-label="Report actions">
            <IconButton icon={Copy} label="Copy Markdown" tip="Copy Markdown" onClick={() => void copy()} disabled={!record.markdown} />
            <IconButton icon={Download} label="Download Markdown" tip="Download .md" onClick={download} disabled={!record.markdown} />
            <IconButton icon={Printer} label="Print" tip="Print" onClick={() => window.print()} disabled={!record.markdown} />
            {running ? null : <IconButton icon={Trash2} label="Delete report" tip="Delete report" tone="stop" onClick={() => void remove()} busy={busy} />}
            {!running && (record.status === 'partial' || record.status === 'failed') ? (
              <IconButton icon={Play} label="Carry on" tip="Carry on" tone="go" onClick={() => void carryOn()} busy={busy} />
            ) : null}
            {running ? (
              <>
                {record.stage === 'plan_ready' ? null : <IconButton icon={Plus} label="Add a question" tip="Add a question" tone="go" pressed={mode === 'question'} onClick={() => setMode(mode === 'question' ? null : 'question')} />}
                <IconButton icon={Square} label="Stop and keep what is found" tip="Stop and keep what is found" tone="stop" onClick={() => void stop()} busy={busy} />
              </>
            ) : (
              <IconButton icon={MessageSquarePlus} label="Ask a follow-up" tip="Ask a follow-up" tone="go" pressed={mode === 'followup'} onClick={() => setMode(mode === 'followup' ? null : 'followup')} />
            )}
          </div>
          {mode ? (
            <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 pt-1 sm:flex-row print:hidden">
              <label className="sr-only" htmlFor="research-draft">
                {mode === 'question' ? 'A question to add' : 'Your follow-up question'}
              </label>
              <input
                id="research-draft"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={2000}
                placeholder={mode === 'question' ? 'Add a question to this run' : 'Ask a follow-up'}
                className="min-h-11 min-w-0 flex-1 rounded border border-ink-700 bg-ink-900 px-3 text-sm text-ink-100"
              />
              <Button tone="go" filled busy={busy} icon={mode === 'question' ? Plus : MessageSquarePlus} disabled={!draft.trim()} className="min-h-11">
                {mode === 'question' ? 'Add' : 'Ask'}
              </Button>
            </form>
          ) : null}
          <p role="status" className="text-sm text-ink-400 empty:hidden">{message ?? ''}</p>
        </header>

        {record.stage === 'plan_ready' && running ? (
          <PlanEditor
            questions={record.lanes.map((lane) => lane.question)}
            busy={busy}
            onStart={async (questions) => {
              if (await act({ action: 'plan', questions })) void refresh();
            }}
          />
        ) : record.lanes.length ? (
          <details open={running} className="border-b border-ink-700 py-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-ink-100">{record.lanes.length} {record.lanes.length === 1 ? 'question' : 'questions'}{running ? '' : ' researched'}</summary>
            <ul className="flex flex-col gap-2 pb-3">
              {record.lanes.map((lane: Lane) => {
                const meta = LANE[lane.state];
                const Icon = meta.icon;
                return (
                  <li key={lane.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 text-sm">
                    <span className={`inline-flex items-center gap-1.5 ${meta.tone}`}>
                      <Icon size={16} aria-hidden className={lane.state === 'running' ? 'animate-spin motion-reduce:animate-none' : undefined} />
                      {meta.label}
                    </span>
                    <MarkdownRenderer markdown={lane.question} className="min-w-0 flex-1 text-ink-100" contentClassName="text-sm leading-6" />
                    <span className="text-ink-400">
                      {lane.pagesRead} page{lane.pagesRead === 1 ? '' : 's'}
                    </span>
                    {lane.note && lane.state !== 'done' ? <MarkdownRenderer markdown={lane.note} className="basis-full text-ink-400" contentClassName="text-sm leading-6" /> : null}
                  </li>
                );
              })}
            </ul>
          </details>
        ) : null}

        <div className="pt-4 text-sm leading-relaxed text-ink-100 print:text-black [&_h1]:hidden [&_h2]:mb-1 [&_h2]:mt-5 [&_h2]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5">
          {record.markdown ? (
            <MarkdownRenderer markdown={prepareMarkdown(withoutSources(record.markedMarkdown || record.markdown))} componentsOverride={components} className="text-sm leading-relaxed" contentClassName="[&_h1]:hidden [&_h2]:mb-1 [&_h2]:mt-5 [&_p]:my-2" />
          ) : (
            record.stage === 'plan_ready' && running ? null : <p className="text-ink-400">{running ? 'The report will appear here when it is written.' : 'There is no report text.'}</p>
          )}
        </div>
      </article>

      <aside className="w-full shrink-0 lg:sticky lg:top-4 lg:w-80" aria-label="Sources">
        {openSource !== null || openClaim !== null ? (
          <Detail
            record={record}
            openSource={openSource}
            openClaim={openClaim}
            sourceOf={sourceOf}
            quotesFor={quotesFor}
            onClose={() => {
              setOpenSource(null);
              setOpenClaim(null);
            }}
          />
        ) : null}
        <h2 className="pb-2 pt-4 text-sm font-semibold text-ink-100 lg:pt-0">Pages read ({readSources.length})</h2>
        {readSources.length ? (
          <ol className="flex flex-col divide-y divide-ink-700 border-y border-ink-700">
            {readSources.map((s) => (
              <li key={s.n}>
                <button
                  type="button"
                  onClick={() => {
                    setOpenSource(s.n);
                    setOpenClaim(null);
                  }}
                  className="flex min-h-11 w-full flex-col gap-0.5 py-2 text-left text-sm hover:bg-ink-900"
                >
                  <span className="break-words text-ink-100">
                    <span className="text-accent">[{s.n}]</span> {s.title}
                  </span>
                  <span className="break-all text-xs text-ink-400">{s.address}</span>
                  <span className="text-xs text-ink-400">
                    {s.date ?? 'No date'}
                    {s.truncated ? ' · Cut short: only the start of the page was read' : ''}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-ink-400">No pages read yet.</p>
        )}
      </aside>
    </div>
  );
}

function Detail({
  record,
  openSource,
  openClaim,
  sourceOf,
  quotesFor,
  onClose,
}: {
  record: ResearchRecord;
  openSource: number | null;
  openClaim: string | null;
  sourceOf: (n: number) => ResearchSource | undefined;
  quotesFor: (predicate: (f: ResearchRecord['findings'][number]) => boolean) => ResearchRecord['findings'];
  onClose: () => void;
}) {
  const close = (
    <div className="flex justify-end">
      <IconButton icon={X} label="Close" tip="Close" onClick={onClose} />
    </div>
  );
  if (openClaim !== null) {
    const claim: Claim | undefined = record.claims.find((c) => c.id === openClaim);
    if (!claim) return null;
    const meta = CLAIM[claim.status];
    const Icon = meta.icon;
    const quotes = quotesFor((f) => claim.findings.includes(f.id));
    return (
      <section className="flex flex-col gap-2 border border-ink-700 p-3 text-sm" aria-label="Claim">
        <p className={`inline-flex items-center gap-1.5 ${meta.tone}`}>
          <Icon size={16} aria-hidden />
          {meta.label}
        </p>
        <MarkdownRenderer markdown={claim.text.replace(/\s*\[F?\d+\]/g, '').trim()} className="text-ink-100" contentClassName="text-sm leading-6" />
        {claim.note ? <MarkdownRenderer markdown={claim.note} className="text-ink-400" contentClassName="text-sm leading-6" /> : null}
        {quotes.map((f) => (
          <blockquote key={f.id} className="border-l-2 border-ink-700 pl-2 text-ink-400">
            “{f.quote}” <span className="text-xs">[{f.source}]</span>
          </blockquote>
        ))}
        {close}
      </section>
    );
  }
  const source = openSource !== null ? sourceOf(openSource) : undefined;
  if (!source) return null;
  const quotes = quotesFor((f) => f.source === source.n);
  const web = webAddress(source.address);
  return (
    <section className="flex flex-col gap-2 border border-ink-700 p-3 text-sm" aria-label="Source">
      <p className="text-ink-100">
        <span className="font-mono text-xs text-accent">[{source.n}]</span> {source.title}
      </p>
      {web ? (
        <a href={web} target="_blank" rel="noreferrer noopener" className="break-all text-xs text-accent underline-offset-2 hover:underline">
          {web}
        </a>
      ) : (
        <p className="break-all text-xs text-ink-400">{source.address}</p>
      )}
      <p className="text-xs text-ink-400">
        {source.date ?? 'No date'} · {sourceStatus(source)}
      </p>
      {source.truncated ? <p className="text-xs text-ink-400">Cut short: only the start of the page was read.</p> : null}
      {source.error ? <p className="text-xs text-ink-400">{source.error}</p> : null}
      {quotes.length ? <p className="pt-1 text-ink-400">Quoted in the report</p> : null}
      {quotes.map((f) => (
        <blockquote key={f.id} className="border-l-2 border-ink-700 pl-2 text-ink-100">
          “{f.quote}”
        </blockquote>
      ))}
      {source.passages ? (
        <details className="text-xs text-ink-400">
          <summary className="min-h-11 cursor-pointer py-2 text-ink-100">Stored page text</summary>
          <p className="max-h-64 overflow-auto whitespace-pre-wrap break-words">{source.passages.slice(0, 4000)}</p>
        </details>
      ) : null}
      {close}
    </section>
  );
}

