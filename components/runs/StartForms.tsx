'use client';

import { useId, useState, type FormEvent } from 'react';
import { FREE_ROUTER_MODELS, NVIDIA_MODELS, getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { getApiKey } from '@/components/code-space/workspace/helpers';
import { useDiagramStore } from '@/lib/state/store';
import { startComparison, startReview, type ModelChoice, type ProjectChoice } from './runsApi';
import { Button, Field, field } from './ui';

/** The model settings already chosen in the app: provider, key and endpoint. Only the model name is picked here. */
function useModelSettings() {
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

export function ReviewForm({ projects, onStarted }: FormProps) {
  const settings = useModelSettings();
  const listId = useId();
  const [projectId, setProjectId] = useState('');
  const [kind, setKind] = useState<'uncommitted' | 'branch' | 'pull_request'>('uncommitted');
  const [ref, setRef] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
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
    const started = await startReview({ projectRoot: project.rootPath, projectName: project.name, source, model: settings.target(model ?? settings.chosen) });
    setBusy(false);
    if (started.ok) onStarted();
    else setError(started.error);
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Review a change">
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
      {error && <p role="alert" className="text-[13px] text-[var(--rl-edit)]">{error}</p>}
      <Button primary type="submit" disabled={busy || !project}>
        {busy ? 'Starting…' : 'Start review'}
      </Button>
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
  const models = picked ?? [settings.chosen, settings.suggestions.find((name) => name !== settings.chosen) ?? ''];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!project) return;
    const named = models.map((name) => name.trim()).filter(Boolean);
    if (!task.trim()) return setError('Say what the task is.');
    if (named.length < 2) return setError('Name at least two models.');
    setBusy(true);
    setError(null);
    const started = await startComparison({ projectRoot: project.rootPath, projectName: project.name, task: task.trim(), models: named.map(settings.target) });
    setBusy(false);
    if (!started.ok) return setError(started.error);
    setTask('');
    onStarted();
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Compare models">
      <ProjectSelect projects={projects} value={project?.id ?? ''} onChange={setProjectId} />
      <Field label="Task">
        <textarea className={`${field} min-h-24 py-2`} value={task} onChange={(e) => setTask(e.target.value)} />
      </Field>
      <div className="grid gap-3 md:grid-cols-2">
        {models.map((name, i) => (
          <Field key={i} label={`Model ${i + 1} (${settings.providerId})`}>
            <input className={field} list={listId} value={name} onChange={(e) => setPicked(models.map((old, j) => (j === i ? e.target.value : old)))} />
          </Field>
        ))}
        <datalist id={listId}>{settings.suggestions.map((name) => <option key={name} value={name} />)}</datalist>
      </div>
      <p className="text-[13px] text-[var(--rl-muted)]">Each model works on its own copy of the last commit. Your files change only if you keep a result.</p>
      {error && <p role="alert" className="text-[13px] text-[var(--rl-edit)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button primary type="submit" disabled={busy || !project}>
          {busy ? 'Starting…' : 'Start comparison'}
        </Button>
        {models.length < 4 && <Button onClick={() => setPicked([...models, ''])}>Add a model</Button>}
      </div>
    </form>
  );
}
