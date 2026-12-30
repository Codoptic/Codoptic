'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, Settings } from 'lucide-react';
import { Button, Dialog, Field, field, IconButton, Switch } from '@/components/ui';
import { STAGES, type DeliveryLine } from '@/lib/code-space/runtime/delivery/view';
import type { DeliverySettings } from '@/lib/code-space/runtime/delivery/settings';
import type { GithubStatus } from '@/lib/code-space/runtime/delivery/ghStatus';
import type { ProjectChoice } from './runsApi';
import { openDelivery, readDelivery, saveDelivery, startFixDelivery, type DeliveryProjectView } from './deliveryApi';

const RELOAD_MS = 30_000;

const DEFAULTS: DeliverySettings = { enabled: false, label: 'codoptic', openAs: 'wait', watchMain: true, showScreenshotsOnPublic: false };

function GithubNotice({ status }: { status: Extract<GithubStatus, { ready: false }> }) {
  return (
    <div role="status" className="rounded-xl border border-warn/40 p-4">
      <p className="text-[15px] font-medium text-ink-100">{status.title}</p>
      <p className="mt-1 text-[14px] leading-6 text-ink-300">{status.how} Until then, nothing can be switched on.</p>
    </div>
  );
}

/** The five stages as a slim line; the current one is named in words beneath it. */
function StageTrack({ line }: { line: DeliveryLine }) {
  const step = line.current ? STAGES.indexOf(line.current) + 1 : 0;
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <ol aria-label="Stages" className="flex gap-1">
        {STAGES.map((stage) => {
          const done = line.done.includes(stage);
          const now = line.current === stage;
          return (
            <li key={stage} aria-current={now ? 'step' : undefined} className={`h-1.5 flex-1 rounded-full ${done ? 'bg-accent-cool' : now ? 'bg-accent' : 'bg-ink-700'}`}>
              <span className="sr-only">{stage}{done ? ', done' : now ? ', now' : ''}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-[12px] leading-4 text-ink-400">
        {line.phase ? <span className="text-ink-200">{line.phase}</span> : line.current ? <><span className="text-ink-200">{line.current}</span> · step {step} of {STAGES.length}</> : 'Stopped'}
      </p>
    </div>
  );
}

function LineRow({ line, busy, onOpen, onFix }: { line: DeliveryLine; busy: boolean; onOpen: (mode: 'review' | 'draft') => void; onFix: () => void }) {
  return (
    <li className="flex flex-col gap-2 border-t border-ink-800 py-3 first:border-t-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <a href={line.url} target="_blank" rel="noreferrer" className="break-words text-[15px] font-medium text-ink-100 hover:underline">#{line.issue} {line.title}</a>
          {line.needsYou ? <span className="text-[12px] font-medium text-warn">Needs you</span> : null}
        </div>
        <StageTrack line={line} />
        <p className="mt-1.5 text-[13px] leading-5 text-ink-300">{line.waitingFor}</p>
        {line.prUrl ? (
          <a href={line.prUrl} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[13px] text-accent hover:underline">
            Pull request <ArrowUpRight size={14} aria-hidden />
          </a>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 sm:pt-0.5">
        {line.action === 'open_review' || line.action === 'open_draft' ? (
          <>
            <Button tone="go" filled busy={busy} onClick={() => onOpen('review')}>Open for review</Button>
            <Button busy={busy} onClick={() => onOpen('draft')}>As a draft</Button>
          </>
        ) : line.action === 'start_fix' ? (
          <Button tone="go" filled busy={busy} onClick={onFix}>Start a fix</Button>
        ) : line.action === 'retry_fix' ? (
          <Button tone="go" filled busy={busy} onClick={onFix}>Try the fix again</Button>
        ) : line.action === 'retry' ? (
          <p className="text-[13px] text-ink-400">Add the label again to start over.</p>
        ) : null}
      </div>
    </li>
  );
}

function ProjectCard({ view, busy, onSettings, onOpen, onFix }: {
  view: DeliveryProjectView;
  busy: boolean;
  onSettings: () => void;
  onOpen: (line: DeliveryLine, mode: 'review' | 'draft') => void;
  onFix: (line: DeliveryLine) => void;
}) {
  const active = view.lines.filter((line) => !line.finished);
  const earlier = view.lines.filter((line) => line.finished);
  const on = view.settings.enabled;
  return (
    <article aria-label={view.projectName} className="rounded-xl border border-ink-700 bg-ink-900 p-4">
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold text-ink-100">{view.projectName}</h3>
          <p className="text-[13px] text-ink-400">{on ? <span className="text-accent-cool">On</span> : 'Off'}</p>
        </div>
        <IconButton icon={Settings} label={`Settings for ${view.projectName}`} tip="Settings" onClick={onSettings} />
      </header>
      {on ? (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-ink-400">Label</dt>
          <dd className="text-ink-200">{view.settings.label}</dd>
          <dt className="text-ink-400">Opens</dt>
          <dd className="text-ink-200">{view.settings.openAs === 'draft' ? 'As a draft by itself' : 'After my yes'}</dd>
          <dt className="text-ink-400">Watches main</dt>
          <dd className="text-ink-200">{view.settings.watchMain ? 'After a merge' : 'No'}</dd>
        </dl>
      ) : (
        <p className="mt-3 text-[13px] leading-5 text-ink-300">Off. Use the gear to turn it on.</p>
      )}
      {on && view.lines.length === 0 ? (
        <p className="mt-4 rounded-lg bg-ink-850 px-3 py-2 text-[13px] leading-5 text-ink-200">
          Try it: add the label “{view.settings.label}” to an open issue in this repository. A run starts within a few minutes.
        </p>
      ) : null}
      {active.length > 0 ? (
        <ul className="mt-3">
          {active.map((line) => (
            <LineRow key={line.key} line={line} busy={busy} onOpen={(mode) => onOpen(line, mode)} onFix={() => onFix(line)} />
          ))}
        </ul>
      ) : null}
      {earlier.length > 0 ? (
        <details className="group mt-3 border-t border-ink-800 pt-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-medium text-ink-300 hover:text-ink-100 [&::-webkit-details-marker]:hidden">
            Earlier · {earlier.length}
            <ChevronDown size={16} aria-hidden className="transition-transform group-open:rotate-180" />
          </summary>
          <ul className="mt-1">
            {earlier.map((line) => (
              <LineRow key={line.key} line={line} busy={busy} onOpen={(mode) => onOpen(line, mode)} onFix={() => onFix(line)} />
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}

function SettingsDialog({ view, github, busy, error, onSave, onClose }: {
  view: DeliveryProjectView;
  github: GithubStatus | null;
  busy: boolean;
  error: string | null;
  onSave: (patch: Partial<DeliverySettings>) => void;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(view.settings.label);
  const ready = github?.ready !== false;
  const on = view.settings.enabled;
  return (
    <Dialog title={`Start work from issues: ${view.projectName}`} description="Codoptic starts a run for each issue with the label, on its own branch." onClose={onClose} width={520} actions={<Button onClick={onClose}>Done</Button>}>
      <div className="space-y-4">
        {github && !github.ready ? <GithubNotice status={github} /> : null}
        {error ? <p role="alert" className="text-[13px] text-danger">{error}</p> : null}
        <Switch
          label="Start work from issues"
          hint={on ? 'Runs start for issues with the label.' : 'Off. Nothing starts until you turn it on.'}
          checked={on}
          disabled={busy || (!on && !ready)}
          onChange={(enabled) => onSave({ enabled })}
        />
        {on ? (
          <>
            <Field label="Label on an issue that starts a run">
              <input className={field} value={label} maxLength={50} disabled={busy} onChange={(event) => setLabel(event.target.value)} onBlur={() => label !== view.settings.label && onSave({ label })} />
            </Field>
            <Field label="Pull requests">
              <select className={field} value={view.settings.openAs} disabled={busy} onChange={(event) => onSave({ openAs: event.target.value as 'wait' | 'draft' })}>
                <option value="wait">Open after my yes</option>
                <option value="draft">Open as a draft by itself</option>
              </select>
            </Field>
            <Switch label="Watch main after a merge" hint="Follows the checks on main for a while, and says if one breaks." checked={view.settings.watchMain} disabled={busy} onChange={(watchMain) => onSave({ watchMain })} />
            <Switch label="Show screenshots on public pull requests" hint="Off by default. Pictures of screens go on a public repository only when this is on." checked={view.settings.showScreenshotsOnPublic} disabled={busy} onChange={(showScreenshotsOnPublic) => onSave({ showScreenshotsOnPublic })} />
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * "Start work from issues": one card per project. Each shows its issues as calm rows (the five stages, what each waits for, and
 * the one action that matters). Finished items fold into "Earlier". Settings live behind a gear. Works at phone width.
 */
export function DeliveryBoard({ projects }: { projects: ProjectChoice[] }) {
  const [views, setViews] = useState<DeliveryProjectView[]>([]);
  const [github, setGithub] = useState<GithubStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const outcome = await readDelivery();
    if (outcome.ok) {
      setViews(outcome.value.projects);
      setGithub(outcome.value.github);
      setError(null);
      setLoaded(true);
    } else setError(outcome.error);
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), RELOAD_MS);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (work: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    setBusy(true);
    const outcome = await work();
    setBusy(false);
    if (!outcome.ok) setError(outcome.error);
    await load();
  };

  // Every project on this Mac that has a GitHub remote; a project never set up shows with the defaults.
  const cards: DeliveryProjectView[] = [
    ...projects.map((project) => views.find((view) => view.projectRoot === project.rootPath) ?? { projectRoot: project.rootPath, projectName: project.name, settings: DEFAULTS, lines: [] }),
    ...views.filter((view) => !projects.some((project) => project.rootPath === view.projectRoot)),
  ];
  const editingView = cards.find((view) => view.projectRoot === editing) ?? null;

  return (
    <section aria-label="Start work from issues" className="mx-auto w-full max-w-3xl space-y-4 p-3 sm:p-4">
      <div>
        <h2 className="text-[17px] font-semibold text-ink-100">Start work from issues</h2>
        <p className="mt-1 text-[14px] leading-6 text-ink-300">
          Codoptic can start a run for each issue that gets your label. The run works in its own copy on its own branch, and nothing is posted to GitHub until you say yes.
        </p>
      </div>
      {github && !github.ready ? <GithubNotice status={github} /> : null}
      {error && !editingView ? <p role="alert" className="text-[13px] text-danger">{error}</p> : null}
      {!loaded && !error ? <p className="text-[14px] text-ink-400">Reading the issues…</p> : null}
      {loaded && cards.length === 0 ? <p className="text-[14px] text-ink-300">No project on this Mac has a GitHub remote yet. Open one, and it appears here.</p> : null}
      {cards.map((view) => (
        <ProjectCard
          key={view.projectRoot}
          view={view}
          busy={busy}
          onSettings={() => setEditing(view.projectRoot)}
          onOpen={(line, mode) => void run(async () => {
            const outcome = await openDelivery(view.projectRoot, line.key, mode);
            return outcome.ok ? { ok: true as const } : { ok: false as const, error: outcome.error };
          })}
          onFix={(line) => void run(async () => {
            const outcome = await startFixDelivery(view.projectRoot, line.key);
            return outcome.ok ? { ok: true as const } : { ok: false as const, error: outcome.error };
          })}
        />
      ))}
      {editingView ? (
        <SettingsDialog
          view={editingView}
          github={github}
          busy={busy}
          error={error}
          onClose={() => {
            setEditing(null);
            setError(null);
          }}
          onSave={(patch) => void run(async () => {
            const outcome = await saveDelivery(editingView.projectRoot, editingView.projectName, patch);
            return outcome.ok ? { ok: true as const } : { ok: false as const, error: outcome.error };
          })}
        />
      ) : null}
    </section>
  );
}
