'use client';

import { Check, Download, Minimize2, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { field } from '@/components/ui/Field';
import type { SlashCommand } from '@/lib/code-space/client/commandRequests';
import { describeNetworkError } from '@/lib/code-space/client/networkError';
import { formatDuration, formatTokens, shortModel, type RunInfo } from '@/lib/code-space/runInfo';
import type { ClaudeSkillOffer } from '@/lib/code-space/runtime/claudeSkills';
import type { ContextUse } from '@/lib/code-space/runtime/contextControl';
import { useDiagramStore } from '@/lib/state/store';
import { resolveApiKey, resolveModel } from './workspace/runProvider';

export interface Conversation {
  sessionId: string;
  projectRoot: string;
  runId?: string;
}

async function contextRequest<T>(action: 'show' | 'compact', conversation: Conversation, focus?: string): Promise<T> {
  const { provider } = useDiagramStore.getState();
  const response = await fetch('/api/code-space/context', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...conversation, focus, providerId: provider.provider, model: resolveModel(provider), apiKey: resolveApiKey(provider), endpoint: provider.provider === 'local' ? (provider.localBaseUrl ?? undefined) : provider.endpoint || undefined }),
  });
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error ?? 'Could not update the conversation. Try again.');
  return body;
}

/** Shortens the conversation and says what came of it, in one line. */
export async function compactConversation(conversation: Conversation, focus: string): Promise<string> {
  const outcome = await contextRequest<{ later?: boolean; before?: number; after?: number; byModel?: boolean }>('compact', conversation, focus || undefined);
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
    <Dialog title="Context and usage" onClose={onClose} width={520} actions={use && <Button icon={Minimize2} tone="go" onClick={() => setAskShorten(true)}>Shorten it now</Button>}>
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
export function SkillsDialog({ skills, onPick, onChanged, onClose }: { skills: readonly SlashCommand[]; onPick: (name: string) => void; onChanged: () => void; onClose: () => void }) {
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
