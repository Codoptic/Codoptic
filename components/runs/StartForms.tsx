'use client';

import { useId, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { FREE_ROUTER_MODELS, NVIDIA_MODELS, getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { getApiKey } from '@/components/code-space/workspace/helpers';
import { useDiagramStore } from '@/lib/state/store';
import { Button, Field, IconButton, field } from '@/components/ui';
import { startAudit, startComparison, startReview, type ModelChoice, type ProjectChoice } from './runsApi';

/** The model settings already chosen in the app: provider, key and endpoint. Only the model name is picked here. */
export function useModelSettings() {
  const provider = useDiagramStore((s) => s.provider);
  const suggestions: readonly string[] = provider.provider === 'freerouter' ? FREE_ROUTER_MODELS : provider.provider === 'nvidia' ? NVIDIA_MODELS : [];
  const chosen = provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider);
  const target = (model: string): ModelChoice => ({
    providerId: provider.provider,
    model: model.trim(),
    apiKey: provider.apiKey || getApiKey(provider.provider) || undefined,
    endpoint: provider.endpoint?.trim() || undefined,
  });
  return { providerId: provider.provider, chosen, suggestions, target };
}

function ProjectSelect({ projects, value, onChange }: { projects: ProjectChoice[]; value: string; onChange: (id: string) => void }) {
  return (
    <Field label="Project">
      <select className={field} value={value} onChange={(e) => onChange(e.target.value)}>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name} ({project.rootPath})
          </option>
        ))}
      </select>
    </Field>
  );
}

interface FormProps {
  projects: ProjectChoice[];
  onStarted: () => void;
}

/** A security audit of a project, or of the folders named in it. Answers with the audit id, and runs in the background. */
export function AuditForm({ projects, onStarted }: FormProps) {
  const settings = useModelSettings();
  const [projectId, setProjectId] = useState('');
  const [folders, setFolders] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const listId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const project = projects.find((item) => item.id === projectId) ?? projects[0];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project) return;
    const scope = [...new Set(folders.split(/[\s,]+/).map((item) => item.trim().replace(/\/+$/, '')).filter(Boolean))];
    setBusy(true);
    setError(null);
    const started = await startAudit({ projectRoot: project.rootPath, projectName: project.name, scope, model: settings.target(model ?? settings.chosen) });
    setBusy(false);
    if (started.ok) onStarted();
    else setError(started.error);
  };

  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Security audit">
      <div className="grid gap-3 md:grid-cols-2">
        <ProjectSelect projects={projects} value={project?.id ?? ''} onChange={setProjectId} />
        <Field label="Folders to audit (optional)">
          <input className={field} placeholder="Whole project" value={folders} onChange={(e) => setFolders(e.target.value)} />
        </Field>
        <Field label={`Model (${settings.providerId})`}>
          <input className={field} list={listId} value={model ?? settings.chosen} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <datalist id={listId}>{settings.suggestions.map((name) => <option key={name} value={name} />)}</datalist>
      </div>
      <p className="text-[13px] text-ink-400">The audit reads the files in parts: entry points, auth, input, secrets, dependencies, shell and file access, and outbound requests. Each finding is checked before you see it. It says what it did not look at.</p>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end">
        <Button tone="go" filled type="submit" disabled={busy || !project}>
          {busy ? 'Starting…' : 'Start audit'}
        </Button>
      </div>
    </form>
  );
}

export function ReviewForm({ projects, onStarted }: FormProps) {
  const settings = useModelSettings();
  const listId = useId();
  const [projectId, setProjectId] = useState('');
  const [kind, setKind] = useState<'uncommitted' | 'branch' | 'pull_request'>('uncommitted');
  const [ref, setRef] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState(false);
  const project = projects.find((item) => item.id === projectId) ?? projects[0];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project) return;
    const number = Number(ref.replace('#', '').trim());
    if (kind === 'branch' && !ref.trim()) return setError('Name the branch to review.');
    if (kind === 'pull_request' && !(Number.isInteger(number) && number > 0)) return setError('Give the pull request number.');
    setBusy(true);
    setError(null);
    const source = kind === 'uncommitted' ? { kind } : kind === 'branch' ? { kind, branch: ref.trim() } : { kind, number };
    const started = await startReview({ projectRoot: project.rootPath, projectName: project.name, source, model: settings.target(model ?? settings.chosen), ...(fix ? { fix: true as const } : {}) });
    setBusy(false);
    if (started.ok) onStarted();
    else setError(started.error);
  };

  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Review a change">
      <div className="grid gap-3 md:grid-cols-2">
        <ProjectSelect projects={projects} value={project?.id ?? ''} onChange={setProjectId} />
        <Field label="What to review">
          <select className={field} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="uncommitted">Uncommitted changes</option>
            <option value="branch">A branch</option>
            <option value="pull_request">A pull request</option>
          </select>
        </Field>
        {kind !== 'uncommitted' && (
          <Field label={kind === 'branch' ? 'Branch name' : 'Pull request number'}>
            <input className={field} value={ref} onChange={(e) => setRef(e.target.value)} />
          </Field>
        )}
        <Field label={`Model (${settings.providerId})`}>
          <input className={field} list={listId} value={model ?? settings.chosen} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <datalist id={listId}>{settings.suggestions.map((name) => <option key={name} value={name} />)}</datalist>
      </div>
      <label className="ui-target inline-flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-ink-300">
        <input type="checkbox" checked={fix} onChange={(event) => setFix(event.target.checked)} className="h-4 w-4 accent-accent-cool" />
        Fix the ticked findings when the review ends
      </label>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end">
        <Button tone="go" filled type="submit" disabled={busy || !project}>
          {busy ? 'Starting…' : 'Start review'}
        </Button>
      </div>
    </form>
  );
}

export function CompareForm({ projects, onStarted }: FormProps) {
  const settings = useModelSettings();
  const listId = useId();
  const [projectId, setProjectId] = useState('');
  const [task, setTask] = useState('');
  const [picked, setPicked] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  const [choose, setChoose] = useState<'manual' | 'auto'>('manual');
  // Three tries by default, from the models already set up. With fewer models, the same one is asked again: each try takes its own approach.
  const pool = [settings.chosen, ...settings.suggestions.filter((name) => name !== settings.chosen)];
  const models = picked ?? [0, 1, 2].map((i) => pool[i] ?? settings.chosen);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project) return;
    const named = models.map((name) => name.trim()).filter(Boolean);
    if (!task.trim()) return setError('Say what the task is.');
    if (named.length < 2) return setError('Name at least two models.');
    setBusy(true);
    setError(null);
    const started = await startComparison({ projectRoot: project.rootPath, projectName: project.name, task: task.trim(), models: named.map(settings.target), choose });
    setBusy(false);
    if (!started.ok) return setError(started.error);
    setTask('');
    setPicked(null);
    onStarted();
  };

  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Compare models">
      <ProjectSelect projects={projects} value={project?.id ?? ''} onChange={setProjectId} />
      <Field label="Task">
        <textarea className={`${field} min-h-24 py-2`} value={task} onChange={(e) => setTask(e.target.value)} />
      </Field>
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-[13px] font-medium text-ink-300">Models to compare</legend>
        {models.map((name, i) => (
          <div key={i} className="flex items-end gap-2">
            <Field label={`Model ${i + 1} (${settings.providerId})`} className="flex-1">
              <input className={field} list={listId} value={name} onChange={(e) => setPicked(models.map((old, j) => (j === i ? e.target.value : old)))} />
            </Field>
            {models.length > 2 && <IconButton icon={X} label={`Remove model ${i + 1}`} tip="Remove this model" tone="stop" onClick={() => setPicked(models.filter((_, j) => j !== i))} />}
          </div>
        ))}
        <datalist id={listId}>{settings.suggestions.map((name) => <option key={name} value={name} />)}</datalist>
        {models.length < 4 && <IconButton icon={Plus} label="Add a model" tone="go" onClick={() => setPicked([...models, ''])} />}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-[13px] font-medium text-ink-300">Who picks the result</legend>
        <label className="ui-target flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-ink-300">
          <input type="radio" name="choose" checked={choose === 'manual'} onChange={() => setChoose('manual')} className="h-4 w-4 accent-accent-cool" />
          I choose
        </label>
        <label className="ui-target flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-ink-300" title="The evidence picks. The winner is kept only when it passes the checks; otherwise nothing is kept.">
          <input type="radio" name="choose" checked={choose === 'auto'} onChange={() => setChoose('auto')} className="h-4 w-4 accent-accent-cool" />
          Automatic
        </label>
      </fieldset>
      <p className="text-[13px] leading-5 text-ink-400">
        Each model works on its own copy of the last commit. Your files change only if you keep a result.
        {' '}About {models.length} times one run: each try is a full run. {choose === 'auto' ? 'Automatic keeps the winner only when it passes the checks, and you can switch to another try with one click.' : ''}
      </p>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end">
        <Button tone="go" filled type="submit" disabled={busy || !project}>
          {busy ? 'Starting…' : 'Start comparison'}
        </Button>
      </div>
    </form>
  );
}
