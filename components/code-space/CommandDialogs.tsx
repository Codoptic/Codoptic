'use client';

import { Check, Download, Minimize2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Dialog, IconButton } from '@/components/ui';
import { CodeSpaceEvals } from '@/components/evals/CodeSpaceEvals';
import { HealthPanel } from '@/components/health/HealthPanel';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { field } from '@/components/ui/Field';
import { EFFORT_LABELS, type EffortLevel } from '@/lib/agent/providers/effort';
import type { SlashCommand } from '@/lib/code-space/client/commandRequests';
import { describeNetworkError } from '@/lib/code-space/client/networkError';
import { formatDuration, formatTokens, shortModel, type RunInfo } from '@/lib/code-space/runInfo';
import type { ClaudeSkillOffer } from '@/lib/code-space/runtime/claudeSkills';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import type { ContextUse } from '@/lib/code-space/runtime/contextControl';
import { useDiagramStore } from '@/lib/state/store';
import { resolveApiKey, resolveModel } from './workspace/runProvider';
import pkg from '@/package.json';
import { SHORTCUTS } from '@/lib/code-space/client/shortcuts';


export interface Conversation {
  sessionId: string;
  projectRoot: string;
  runId?: string;
}

async function contextRequest<T>(action: 'show' | 'compact', conversation: Conversation, focus?: string, cut?: { side: 'upTo' | 'from'; role: 'user' | 'assistant'; text: string }): Promise<T> {
  const { provider } = useDiagramStore.getState();
  const response = await fetch('/api/code-space/context', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...conversation, focus, cut, providerId: provider.provider, model: resolveModel(provider), apiKey: resolveApiKey(provider), endpoint: provider.provider === 'local' ? (provider.localBaseUrl ?? undefined) : provider.endpoint || undefined }),
  });
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? 'Could not update the conversation. Try again.');
  return body;
}

/** Shortens the conversation and says what came of it, in one line. */
export async function compactConversation(conversation: Conversation, focus: string, cut?: { side: 'upTo' | 'from'; role: 'user' | 'assistant'; text: string }): Promise<string> {
  const outcome = await contextRequest<{ later?: boolean; before?: number; after?: number; byModel?: boolean }>('compact', conversation, focus || undefined, cut);
  if (outcome.later) return 'The agent shortens its conversation at its next step and carries on.';
  return `Shortened from about ${formatTokens(outcome.before ?? 0)} to ${formatTokens(outcome.after ?? 0)} tokens.${outcome.byModel ? '' : ' The model gave no summary, so only the facts of the work were kept.'}`;
}

const PART_TONE = ['bg-accent', 'bg-accent-warm', 'bg-accent-cool', 'bg-ink-400', 'bg-warn'];

/** `/context` and `/usage`: how full the conversation is and what fills it, and what the last run has used. */
export function UsageDialog({ conversation, run, onCompact, onClose }: { conversation: Conversation | null; run?: RunInfo; onCompact: () => void; onClose: () => void }) {
  const [use, setUse] = useState<ContextUse | null>(null);
  // Shortening rewrites the older messages, so it asks first.
  const [askShorten, setAskShorten] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { sessionId, projectRoot, runId } = conversation ?? {};
  useEffect(() => {
    if (!sessionId || !projectRoot) return setProblem('This conversation has nothing in it yet.');
    contextRequest<ContextUse>('show', { sessionId, projectRoot, runId }).then(setUse, (error) => setProblem(describeNetworkError(error)));
  }, [sessionId, projectRoot, runId]);
  const share = use ? Math.min(100, (use.tokens / use.window) * 100) : 0;
  return (
    <Dialog title="Context and usage" onClose={onClose} width={520} actions={use && <IconButton icon={Minimize2} label="Shorten this conversation" tip="Shorten it now" tone="go" onClick={() => setAskShorten(true)} />}>
      <ConfirmDialog
        open={askShorten}
        title="Shorten this conversation?"
        message="Older messages become a summary. The exact wording of those messages is lost."
        confirmLabel="Shorten it"
        tone="go"
        onCancel={() => setAskShorten(false)}
        onConfirm={() => {
          setAskShorten(false);
          onCompact();
        }}
      />
      <section aria-label="Room in the conversation">
        <h3 className="font-medium text-ink-100">Room in the conversation</h3>
        {problem && <p className="mt-1 text-ink-400">{problem}</p>}
        {!use && !problem && <p className="mt-1 text-ink-400">Looking…</p>}
        {use && (
          <>
            <p className="mt-1 text-ink-400">About {formatTokens(use.tokens)} of {formatTokens(use.window)} tokens ({share < 1 ? 'under 1' : Math.round(share)}%). It is shortened by itself at {formatTokens(use.shortensAt)}.</p>
            <div aria-hidden className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-ink-800">
              {use.parts.map((part, index) => <span key={part.name} className={PART_TONE[index % PART_TONE.length]} style={{ width: `${(part.tokens / use.window) * 100}%` }} />)}
            </div>
            <ul className="mt-3">
              {use.parts.map((part, index) => (
                <li key={part.name} className="flex min-h-8 items-center gap-2 text-[13px]">
                  <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-sm ${PART_TONE[index % PART_TONE.length]}`} />
                  <span className="flex-1">{part.name}</span>
                  <span className="tabular-nums text-ink-400">{formatTokens(part.tokens)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {run && (
        <section aria-label="Last run" className="mt-5 border-t border-ink-700 pt-4">
          <h3 className="font-medium text-ink-100">{run.endedAt ? 'Last run' : 'This run'}</h3>
          <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-4">
            {[
              ['Time', formatDuration((run.endedAt ?? Date.now()) - run.startedAt)],
              ['Replies', String(run.turns)],
              ['Tokens read', formatTokens(run.inputTokens)],
              ['Tokens written', formatTokens(run.outputTokens)],
            ].map(([name, value]) => <div key={name}><dt className="text-ink-400">{name}</dt><dd className="font-medium tabular-nums text-ink-100">{value}</dd></div>)}
          </dl>
          {run.model && <p className="mt-2 text-[13px] text-ink-400">Answered by {shortModel(run.model)}</p>}
        </section>
      )}
    </Dialog>
  );
}

const RECAP_STATES = new Set(['waiting', 'done', 'failed', 'stopped', 'interrupted']);

/** `/recap`: what finished, failed or needs an answer, from the conversations on this Mac. */
export function RecapDialog({ onPick, onClose }: { onPick?: (sessionId: string) => void; onClose: () => void }) {
  const [rows, setRows] = useState<ConversationState[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/code-space/runs/recent').then(async (response) => {
      const body = (await response.json().catch(() => null)) as { conversations?: ConversationState[]; error?: string } | null;
      if (!response.ok || !body) throw new Error(body?.error ?? 'The recap could not be read.');
      setRows((body.conversations ?? []).filter((item) => RECAP_STATES.has(item.state)).slice(0, 30));
    }).catch((error: Error) => setProblem(describeNetworkError(error)));
  }, []);
  return (
    <Dialog title="Recap" description="What finished, failed or needs an answer." onClose={onClose} width={520}>
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      {!rows && !problem && <p className="text-ink-400">Looking…</p>}
      {rows?.length === 0 && <p className="text-ink-400">Nothing has finished or asked for you yet.</p>}
      <ul className="divide-y divide-ink-700">
        {rows?.map((item) => (
          <li key={item.sessionId}>
            <button type="button" className="ui-row flex w-full flex-col items-start gap-0.5 rounded-md px-1 py-2 text-left text-[13px] hover:bg-ink-800" onClick={() => { onPick?.(item.sessionId); onClose(); }}>
              <span className="font-medium text-ink-100">{item.title}</span>
              <span className="text-ink-400">{item.state === 'waiting' ? 'Needs your answer' : item.state === 'done' ? (item.needsLook ? 'Finished, check the result' : 'Finished') : item.state === 'failed' ? 'Failed' : item.state === 'stopped' ? 'Stopped' : 'Cut off'} · {item.projectName}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function CommandList({ commands, onPick }: { commands: readonly SlashCommand[]; onPick: (name: string) => void }) {
  return (
    <ul className="-mx-2">
      {commands.map((command) => (
        <li key={`${command.origin}:${command.name}`}>
          <button type="button" onClick={() => onPick(command.name)} className="ui-row flex w-full flex-wrap items-baseline gap-x-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-ink-800">
            <span className="font-mono text-accent">/{command.name}</span>
            {command.argumentHint && <span className="font-mono text-ink-400">{command.argumentHint}</span>}
            <span className="min-w-0 basis-full text-ink-400 sm:basis-auto sm:flex-1">{command.description}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface ConversationRow {
  id: string;
  title: string;
  project: string;
  updatedAt: number;
}

const when = (at: number) => new Date(at).toLocaleString('en-AU', Date.now() - at < 20 * 3_600_000 ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short' });

/** `/resume`: the other conversations, newest first, found by title or project. Enter opens the first. */
export function ResumeDialog({ conversations, onPick, onClose }: { conversations: readonly ConversationRow[]; onPick: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const found = conversations.filter((row) => `${row.title} ${row.project}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 60);
  return (
    <Dialog title="Go back to a conversation" onClose={onClose} width={560}>
      <input data-autofocus aria-label="Find a conversation" className={field} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && found[0]) onPick(found[0].id); }} placeholder="Find a conversation" />
      {!found.length && <p className="py-6 text-center text-ink-400">No conversation matches.</p>}
      <ul className="-mx-2 mt-2">
        {found.map((row) => (
          <li key={row.id}>
            <button type="button" onClick={() => onPick(row.id)} className="ui-row flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-ink-800">
              <span className="min-w-0 flex-1"><span className="block truncate text-ink-100">{row.title}</span><span className="block truncate text-ink-400">{row.project}</span></span>
              <span className="shrink-0 tabular-nums text-ink-400">{when(row.updatedAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** Skills by the pack they belong to, each pack folded: one can hold a hundred. A search opens what it finds. */
function SkillGroups({ skills, open, onPick }: { skills: readonly SlashCommand[]; open: boolean; onPick: (name: string) => void }) {
  const single = skills.filter((skill) => !skill.name.includes(':'));
  const packs = Map.groupBy(skills.filter((skill) => skill.name.includes(':')), (skill) => skill.name.slice(0, skill.name.indexOf(':')));
  return (
    <>
      {single.length > 0 && <CommandList commands={single} onPick={onPick} />}
      {[...packs].map(([pack, items]) => (
        <details key={`${pack}-${open}`} open={open} className="border-t border-ink-700">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px]"><span className="font-mono text-ink-100">{pack}:</span><span className="text-ink-400">{items.length} skill{items.length === 1 ? '' : 's'}</span></summary>
          <CommandList commands={items} onPick={onPick} />
        </details>
      ))}
    </>
  );
}

/** `/help`: every command, then the person's own and the skills. Choosing one puts it in the message box. */
export function HelpDialog({ commands, onPick, onClose }: { commands: readonly SlashCommand[]; onPick: (name: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase();
    const matching = commands.filter((command) => `${command.name} ${command.aliases?.join(' ') ?? ''} ${command.description}`.toLowerCase().includes(words));
    return [
      { name: 'Commands', items: matching.filter((command) => command.origin === 'app') },
      { name: 'Yours and this project’s', items: matching.filter((command) => command.origin === 'project' || command.origin === 'user') },
      { name: 'Workflows', items: matching.filter((command) => command.origin === 'workflow') },
      { name: 'Skills', items: matching.filter((command) => command.origin === 'skill') },
      { name: 'Tool servers', items: matching.filter((command) => command.origin === 'mcp') },
    ].filter((group) => group.items.length);
  }, [commands, query]);
  return (
    <Dialog title="Commands" description="Type / in the message box to use one." onClose={onClose} width={680}>
      <input data-autofocus aria-label="Find a command" className={field} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a command" />
      {!groups.length && <p className="py-6 text-center text-ink-400">No command matches.</p>}
      {groups.map((group) => <section key={group.name} className="mt-4"><h3 className="mb-1 font-medium text-ink-100">{group.name}</h3>{group.name === 'Skills' ? <SkillGroups skills={group.items} open={query.trim() !== ''} onPick={onPick} /> : <CommandList commands={group.items} onPick={onPick} />}</section>)}
    </Dialog>
  );
}

/** `/skills`: what the agent can use here, and what Claude has on this computer that can be added. */
/** C17: the model a comparison of an agent or skill uses: the session's own model, as a run uses it. */
export interface EvalModelView { providerId: string; model: string; apiKey?: string; endpoint?: string }
/** The conversation's last finished run, which an example can be saved from: its id, and the request it answered. */
export interface LastRun { runId: string; request: string }

export function SkillsDialog({ skills, onPick, onChanged, onClose, projectRoot, model, lastRun }: { skills: readonly SlashCommand[]; onPick: (name: string) => void; onChanged: () => void; onClose: () => void; projectRoot?: string; model?: EvalModelView; lastRun?: LastRun | null }) {
  const [offers, setOffers] = useState<ClaudeSkillOffer[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const wanted = query.trim().toLowerCase();
  const matches = (name: string, about = '') => !wanted || `${name} ${about}`.toLowerCase().includes(wanted);
  const shownOffers = offers?.filter((offer) => matches(offer.name, offer.description));
  const shownSkills = skills.filter((skill) => matches(skill.name, skill.description));
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/code-space/claude-skills', { cache: 'no-store' });
      const body = (await response.json()) as { offers?: ClaudeSkillOffer[]; error?: string };
      if (!response.ok || !body.offers) throw new Error(body.error ?? 'Claude’s skills could not be read.');
      setOffers(body.offers);
    } catch (error) {
      setProblem(describeNetworkError(error));
    }
  }, []);
  useEffect(() => void load(), [load]);
  const change = async (action: 'add' | 'remove', offer: ClaudeSkillOffer) => {
    setBusy(offer.id);
    setProblem(null);
    try {
      const response = await fetch('/api/code-space/claude-skills', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, id: offer.id }) });
      const said = (await response.json().catch(() => null)) as { error?: string; note?: string } | null;
      if (!response.ok) throw new Error(said?.error ?? 'Could not change the skill. Try again.');
      if (said?.note) setProblem(said.note);
      onChanged();
    } catch (error) {
      setProblem(describeNetworkError(error));
    }
    await load();
    setBusy(null);
  };
  return (
    <Dialog title="Skills" description="Instructions the agent reads when a job calls for them. Name one with / to be sure it is used." onClose={onClose} width={680}>
      {projectRoot && model && <SkillExamples skills={skills} projectRoot={projectRoot} model={model} lastRun={lastRun} />}
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      <input data-autofocus type="search" aria-label="Find a skill" className={`${field} mb-4`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a skill" />
      <section aria-label="Skills Claude has">
        <h3 className="font-medium text-ink-100">In Claude on this computer</h3>
        <p className="text-[13px] text-ink-400">Adding one makes a copy for every project here. What it says is sent to the model you use.</p>
        {!offers && !problem && <p className="py-2 text-ink-400">Looking…</p>}
        {offers?.length === 0 && <p className="py-2 text-ink-400">Claude has no skills on this computer.</p>}
        {Boolean(offers?.length) && shownOffers?.length === 0 && <p className="py-2 text-ink-400">None of these match.</p>}
        <ul className="mt-1 divide-y divide-ink-700">
          {shownOffers?.map((offer) => (
            <li key={offer.id} className="flex items-center gap-3 py-2 text-[13px]">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink-100">{offer.name}{offer.kind === 'pack' && <span className="font-normal text-ink-400"> · {offer.skills} skill{offer.skills === 1 ? '' : 's'}</span>}</p>
                <p className="line-clamp-1 text-ink-400" title={offer.description}>{offer.description}</p>
              </div>
              {offer.added === 'same' && <span className="flex items-center gap-1 text-accent-cool"><Check size={16} aria-hidden />Added</span>}
              {offer.added === 'older' && <IconButton icon={RefreshCw} tone="go" label={`Update ${offer.name}`} tip="Update to Claude’s version" busy={busy === offer.id} onClick={() => void change('add', offer)} />}
              {offer.added === 'no' ? <IconButton icon={Download} tone="go" label={`Add ${offer.name}`} tip="Add" busy={busy === offer.id} disabled={busy !== null} onClick={() => void change('add', offer)} /> : <IconButton icon={Trash2} tone="stop" label={`Remove ${offer.name}`} tip="Remove. Claude keeps its own" busy={busy === offer.id} disabled={busy !== null} onClick={() => void change('remove', offer)} />}
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Skills the agent has" className="mt-5 border-t border-ink-700 pt-4">
        <h3 className="mb-1 font-medium text-ink-100">The agent has {skills.length} here</h3>
        <SkillGroups key={wanted ? 'found' : 'all'} skills={shownSkills} open={Boolean(wanted)} onPick={onPick} />
      </section>
    </Dialog>
  );
}

interface NamedHelper {
  name: string;
  origin: string;
  description: string;
  tools?: string[];
  brief: string;
  editable?: boolean;
}

interface ListedHook {
  event: string;
  command: string;
  matcher?: string;
  plugin?: string;
}

/** `/doctor`: the health checks. Nothing runs until Run checks is pressed, because the provider checks send real requests. */
export function DoctorDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Health" description="Checks whether Codoptic can store runs, reach its models and send alerts." onClose={onClose} width={640}>
      <HealthPanel />
    </Dialog>
  );
}

/** `/status`: the project, model and hook trust of this conversation. */
export function StatusDialog({ projectRoot, projectId, model, effort, title, running, onClose }: { projectRoot?: string; projectId?: string; model?: string; effort?: string; title?: string; running?: boolean; onClose: () => void }) {
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [hookCount, setHookCount] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const query = projectRoot ? `root=${encodeURIComponent(projectRoot)}` : projectId ? `projectId=${encodeURIComponent(projectId)}` : '';
  const hooksAt = projectRoot ? `/api/code-space/hooks?${query}` : `/api/phone/hooks?${query}`;
  useEffect(() => {
    if (!query) return;
    void (async () => {
      try {
        const response = await fetch(hooksAt, { cache: 'no-store' });
        const body = (await response.json()) as { hooks?: unknown[]; trusted?: boolean; error?: string };
        if (!response.ok || !body.hooks) throw new Error(body.error ?? 'The hooks could not be read.');
        setTrusted(body.trusted === true);
        setHookCount(body.hooks.length);
        setProblem(null);
      } catch (error) {
        setProblem(describeNetworkError(error));
      }
    })();
  }, [hooksAt, query]);
  return (
    <Dialog title="Status" description="This conversation." onClose={onClose} width={520}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      <ul className="space-y-2 text-[13px]">
        {title && <li><span className="text-ink-400">Conversation</span> · {title}</li>}
        {(projectRoot || projectId) && <li><span className="text-ink-400">Project</span> · {projectRoot ?? projectId}</li>}
        {model && <li><span className="text-ink-400">Model</span> · {model}</li>}
        {effort !== undefined && <li><span className="text-ink-400">Effort</span> · {effort}</li>}
        <li><span className="text-ink-400">Run</span> · {running ? 'working' : 'idle'}</li>
        {hookCount !== null && <li><span className="text-ink-400">Hooks</span> · {hookCount === 0 ? 'none' : `${hookCount}, ${trusted ? 'trusted' : 'waiting for trust'}`}</li>}
      </ul>
    </Dialog>
  );
}

/** `/effort` with no level: the levels this model takes, the one in use marked. Picking one closes it. */
export function EffortDialog({ choices, value, offLabel, onPick, onClose }: { choices: readonly EffortLevel[]; value: EffortLevel; offLabel: 'Off' | 'Default'; onPick: (level: EffortLevel) => void; onClose: () => void }) {
  return (
    <Dialog title="Effort" description="How hard the model thinks. Applies to the next message." onClose={onClose} width={420}>
      {choices.length === 0 ? (
        <p className="text-[13px] text-ink-300">This model has no effort setting.</p>
      ) : (
        <ul className="space-y-2" role="radiogroup" aria-label="Effort">
          {choices.map((level) => (
            <li key={level}>
              <button type="button" role="radio" aria-checked={level === value} onClick={() => onPick(level)} className="ui-target flex w-full items-center justify-between rounded-md border border-ink-700 px-3 py-2 text-left text-[13px] text-ink-100 hover:bg-ink-800 aria-checked:border-accent">
                <span>{level === 'off' ? offLabel : EFFORT_LABELS[level]}</span>
                {level === value && <Check size={16} aria-hidden className="text-accent" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** `/hooks`: the commands this project runs around the agent. Listing them does not run them. */
export function HooksDialog({ projectRoot, projectId, onClose }: { projectRoot?: string; projectId?: string; onClose: () => void }) {
  const [hooks, setHooks] = useState<ListedHook[] | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [unrun, setUnrun] = useState<string[]>([]);
  const query = projectRoot ? `root=${encodeURIComponent(projectRoot)}` : projectId ? `projectId=${encodeURIComponent(projectId)}` : '';
  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(projectRoot ? `/api/code-space/hooks${query ? `?${query}` : ''}` : `/api/phone/hooks${query ? `?${query}` : ''}`, { cache: 'no-store' });
        const body = (await response.json()) as { hooks?: ListedHook[]; trusted?: boolean; problem?: string | null; unrun?: string[]; error?: string };
        if (!response.ok || !body.hooks) throw new Error(body.error ?? 'The hooks could not be read.');
        setHooks(body.hooks);
        setTrusted(body.trusted === true);
        setUnrun(body.unrun ?? []);
        setProblem(body.problem ?? null);
      } catch (error) {
        setProblem(describeNetworkError(error));
      }
    })();
  }, [projectRoot, query]);
  return (
    <Dialog title="Hooks" description="Commands this project runs around the agent. They stay off until you trust them." onClose={onClose} width={680}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      {!hooks && !problem && <p className="text-ink-400">Looking…</p>}
      {hooks && !trusted && hooks.length > 0 && <p className="mb-3 text-[13px] text-ink-400">These hooks wait until you trust this folder.</p>}
      {unrun.length > 0 && <p className="mb-3 text-[13px] text-ink-400">Declared but not run here: {unrun.join(', ')}.</p>}
      {hooks?.length === 0 && <p className="text-ink-400">No hooks in this project.</p>}
      <ul className="divide-y divide-ink-700">
        {hooks?.map((hook, index) => (
          <li key={`${hook.event}:${hook.command}:${index}`} className="py-2 text-[13px]">
            <p className="font-medium text-ink-100">{hook.event}{hook.matcher ? <span className="font-normal text-ink-400"> · {hook.matcher}</span> : null}{hook.plugin ? <span className="font-normal text-ink-400"> · {hook.plugin}</span> : null}</p>
            <p className="truncate font-mono text-ink-400" title={hook.command}>{hook.command}</p>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** `/agents`: named helpers this project and this computer can start, and a way to make or edit one. */
export function AgentsDialog({ projectRoot, projectId, onClose, model, lastRun }: { projectRoot?: string; projectId?: string; onClose: () => void; model?: EvalModelView; lastRun?: LastRun | null }) {
  const [agents, setAgents] = useState<NamedHelper[] | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<NamedHelper | 'new' | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [brief, setBrief] = useState('');
  const [tools, setTools] = useState('');
  const [origin, setOrigin] = useState<'user' | 'project'>('user');
  const [busy, setBusy] = useState(false);
  const query = projectRoot ? `root=${encodeURIComponent(projectRoot)}` : projectId ? `projectId=${encodeURIComponent(projectId)}` : '';
  const load = useCallback(async () => {
    try {
      const response = await fetch(projectRoot ? `/api/code-space/agents${query ? `?${query}` : ''}` : `/api/phone/helpers${query ? `?${query}` : ''}`, { cache: 'no-store' });
      const body = (await response.json()) as { agents?: NamedHelper[]; projectTrusted?: boolean; error?: string };
      if (!response.ok || !body.agents) throw new Error(body.error ?? 'The helpers could not be read.');
      setAgents(body.agents);
      setTrusted(body.projectTrusted === true);
      setProblem(null);
    } catch (error) {
      setProblem(describeNetworkError(error));
    }
  }, [projectRoot, query]);
  useEffect(() => void load(), [load]);
  const open = (agent: NamedHelper | 'new') => {
    setEditing(agent);
    setName(agent === 'new' ? '' : agent.name);
    setDescription(agent === 'new' ? '' : agent.description);
    setBrief(agent === 'new' ? '' : agent.brief);
    setTools(agent === 'new' ? '' : (agent.tools ?? []).join(', '));
    setOrigin(agent !== 'new' && agent.origin === 'project' ? 'project' : 'user');
    setProblem(null);
  };
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(projectRoot ? '/api/code-space/agents' : '/api/phone/helpers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(projectRoot ? { root: projectRoot } : {}),
          ...(projectId ? { projectId } : {}),
          name,
          description,
          brief,
          origin,
          tools: tools.split(',').map((part) => part.trim()).filter(Boolean),
        }),
      });
      const said = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) throw new Error(said?.error ?? 'The helper could not be saved.');
      setEditing(null);
      await load();
    } catch (error) {
      setProblem(describeNetworkError(error));
    }
    setBusy(false);
  };
  if (editing) {
    return (
      <Dialog title={editing === 'new' ? 'New helper' : `Edit ${editing.name}`} onClose={() => setEditing(null)} width={560} actions={<IconButton icon={Check} label="Save this helper" tip="Save" tone="good" busy={busy} onClick={() => void save()} />}>
        {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
        <label className="block text-[13px] text-ink-200">Name<input data-autofocus aria-label="Helper name" className={`${field} mt-1`} value={name} disabled={editing !== 'new'} onChange={(event) => setName(event.target.value)} /></label>
        <label className="mt-3 block text-[13px] text-ink-200">What it is for<input aria-label="Helper description" className={`${field} mt-1`} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
        <label className="mt-3 block text-[13px] text-ink-200">Tools, if it should use only some<input aria-label="Helper tools" className={`${field} mt-1`} value={tools} onChange={(event) => setTools(event.target.value)} placeholder="read_file, search_text" /></label>
        <label className="mt-3 block text-[13px] text-ink-200">Instructions<textarea aria-label="Helper instructions" className={`${field} mt-1 min-h-32`} value={brief} onChange={(event) => setBrief(event.target.value)} /></label>
        {(projectRoot || projectId) && trusted && (
          <label className="mt-3 flex items-center gap-2 text-[13px] text-ink-200">
            <input type="checkbox" checked={origin === 'project'} onChange={(event) => setOrigin(event.target.checked ? 'project' : 'user')} />
            Keep it in this project
          </label>
        )}
        {editing !== 'new' && projectRoot && model && editing.origin === 'project' && (
          <div className="mt-4 border-t border-ink-600 pt-4">
            <CodeSpaceEvals projectRoot={projectRoot} item={`agent:${editing.name}`} copy="project" model={model} lastRunId={lastRun?.runId} lastRunRequest={lastRun?.request} />
          </div>
        )}
      </Dialog>
    );
  }
  return (
    <Dialog title="Helpers" description="Named helpers the agent can start. Make one here, then ask for it by name." onClose={onClose} width={680} actions={<IconButton icon={Plus} label="Make a helper" tip="Make a helper" tone="go" onClick={() => open('new')} />}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      {!agents && !problem && <p className="text-ink-400">Looking…</p>}
      {agents?.length === 0 && <p className="text-ink-400">No named helpers yet.</p>}
      <ul className="divide-y divide-ink-700">
        {agents?.map((agent) => (
          <li key={`${agent.origin}:${agent.name}`} className="flex items-center gap-3 py-2 text-[13px]">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink-100">{agent.name}<span className="font-normal text-ink-400"> · {agent.origin === 'project' ? 'this project' : 'this computer'}</span></p>
              <p className="line-clamp-1 text-ink-400" title={agent.description}>{agent.description}</p>
            </div>
            {agent.editable === true && <IconButton icon={Pencil} tone="change" label={`Edit ${agent.name}`} tip="Edit" onClick={() => open(agent)} />}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

type SandboxView = { summary?: string; active?: boolean; mode?: string; error?: string };

async function readSandbox(phone: boolean): Promise<SandboxView> {
  const response = await fetch(phone ? '/api/phone/sandbox' : '/api/code-space/sandbox', { cache: 'no-store' });
  const body = (await response.json().catch(() => null)) as SandboxView | null;
  if (!response.ok || !body?.summary) throw new Error(body?.error ?? 'The sandbox could not be read.');
  return body;
}

/** `/sandbox`: whether commands run in the shell sandbox. Reading this does not run a command. */
export function SandboxDialog({ phone, onClose }: { phone?: boolean; onClose: () => void }) {
  const [view, setView] = useState<SandboxView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void readSandbox(Boolean(phone)).then(setView, (error: unknown) => setProblem(describeNetworkError(error)));
  }, [phone]);
  return (
    <Dialog title="Sandbox" description="Whether commands run in the shell sandbox." onClose={onClose} width={520}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      {!view && !problem && <p className="text-ink-400">Looking…</p>}
      {view?.summary && <p className="text-[13px] leading-5 text-ink-200">{view.summary}</p>}
    </Dialog>
  );
}

/** `/keybindings`: the shortcuts this page uses. Listing them does not change them. */
export function KeybindingsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keybindings" description="Shortcuts this page uses." onClose={onClose} width={520}>
      <ul className="divide-y divide-ink-700">
        {SHORTCUTS.map((item) => (
          <li key={item.id} className="flex items-baseline justify-between gap-4 py-2 text-[13px]">
            <span className="font-mono text-ink-100">{item.keys}</span>
            <span className="text-right text-ink-400">{item.does}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** `/debug`: version, project, model, sandbox and hooks. Keys and tokens stay out. */
export function DebugDialog({ projectRoot, projectId, model, effort, title, running, onClose }: { projectRoot?: string; projectId?: string; model?: string; effort?: string; title?: string; running?: boolean; onClose: () => void }) {
  const [sandbox, setSandbox] = useState<string | null>(null);
  const [hooks, setHooks] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const phone = Boolean(projectId && !projectRoot);
  const query = projectRoot ? `root=${encodeURIComponent(projectRoot)}` : projectId ? `projectId=${encodeURIComponent(projectId)}` : '';
  useEffect(() => {
    void (async () => {
      try {
        const box = await readSandbox(phone);
        setSandbox(box.summary ?? null);
        if (query) {
          const response = await fetch(phone ? `/api/phone/hooks?${query}` : `/api/code-space/hooks?${query}`, { cache: 'no-store' });
          const body = (await response.json().catch(() => null)) as { hooks?: unknown[]; trusted?: boolean; error?: string } | null;
          if (!response.ok || !body?.hooks) throw new Error(body?.error ?? 'The hooks could not be read.');
          setHooks(body.hooks.length === 0 ? 'none' : `${body.hooks.length}, ${body.trusted ? 'trusted' : 'waiting for trust'}`);
        }
        setProblem(null);
      } catch (error) {
        setProblem(describeNetworkError(error));
      }
    })();
  }, [phone, query]);
  return (
    <Dialog title="Debug" description="What this copy of Codoptic is running. Keys are not shown." onClose={onClose} width={520}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      <ul className="space-y-2 text-[13px]">
        <li><span className="text-ink-400">Version</span> · {pkg.version}</li>
        {title && <li><span className="text-ink-400">Conversation</span> · {title}</li>}
        {(projectRoot || projectId) && <li><span className="text-ink-400">Project</span> · {projectRoot ?? projectId}</li>}
        {model && <li><span className="text-ink-400">Model</span> · {model}</li>}
        {effort !== undefined && <li><span className="text-ink-400">Effort</span> · {effort}</li>}
        <li><span className="text-ink-400">Run</span> · {running ? 'working' : 'idle'}</li>
        {sandbox && <li><span className="text-ink-400">Sandbox</span> · {sandbox}</li>}
        {hooks && <li><span className="text-ink-400">Hooks</span> · {hooks}</li>}
      </ul>
    </Dialog>
  );
}

/** `/eval-review`: scores this project's past review cases from recorded answers. Makes no model call. */
export function EvalReviewDialog({ projectRoot, projectId, onClose }: { projectRoot?: string; projectId?: string; onClose: () => void }) {
  const [output, setOutput] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const query = projectRoot ? `root=${encodeURIComponent(projectRoot)}` : projectId ? `projectId=${encodeURIComponent(projectId)}` : '';
  useEffect(() => {
    if (!query) {
      setProblem('Open a folder first.');
      return;
    }
    void (async () => {
      try {
        const response = await fetch(projectRoot ? `/api/code-space/review-eval?${query}` : `/api/phone/review-eval?${query}`, { cache: 'no-store' });
        const body = (await response.json().catch(() => null)) as { output?: string; error?: string } | null;
        if (!response.ok || typeof body?.output !== 'string') throw new Error(body?.error ?? 'The review cases could not be scored.');
        setOutput(body.output);
        setProblem(null);
      } catch (error) {
        setProblem(describeNetworkError(error));
      }
    })();
  }, [projectRoot, projectId, query]);
  return (
    <Dialog title="Review eval" description="Scores a review rule on this project's past cases. Recorded answers only; no model is called." onClose={onClose} width={560}>
      {problem && <p role="alert" className="mb-3 text-danger">{problem}</p>}
      {!output && !problem && <p className="text-ink-400">Scoring…</p>}
      {output && <pre className="whitespace-pre-wrap text-[13px] leading-5 text-ink-200">{output}</pre>}
    </Dialog>
  );
}

/** C17: the examples of one skill of this project, with a picker. Skills with no file in the project have no comparison. */
function SkillExamples({ skills, projectRoot, model, lastRun }: { skills: readonly SlashCommand[]; projectRoot: string; model: EvalModelView; lastRun?: LastRun | null }) {
  const names = useMemo(() => skills.filter((skill) => skill.origin === 'skill').map((skill) => skill.name), [skills]);
  const [chosen, setChosen] = useState('');
  const pick = chosen || names[0] || '';
  if (!names.length) return null;
  return (
    <section aria-label="Skill examples" className="mb-4 space-y-3">
      <label className="block text-[13px] text-ink-200">
        Examples and comparison for
        <select className={`${field} ml-2`} value={pick} onChange={(event) => setChosen(event.target.value)}>
          {names.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      {pick && <CodeSpaceEvals key={pick} projectRoot={projectRoot} item={`skill:${pick}`} copy="project" model={model} lastRunId={lastRun?.runId} lastRunRequest={lastRun?.request} />}
    </section>
  );
}
