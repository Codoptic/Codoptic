'use client';

import { ArrowLeft, Download, Pause, Pencil, Play, Plus, Undo2, Upload, Zap } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { importAgent } from '@/lib/tic/agents/shareAgent';
import type { AgentCard } from '@/lib/tic/agents/agentView';
import type { TicJobView } from '@/lib/tic/jobs';
import { CompareNow } from './CompareNow';
import { neverSentence } from '@/lib/tic/agents/words';
import { EmptyNote, Heading, type Act } from './shared';
import { ConnectionsSection } from './ConnectionsSection';
import { AgentGallery } from './AgentGallery';
import { ChooseRecipients } from './ChooseRecipients';
import { AgentServers } from './AgentServers';
import type { ConnectionView } from '@/lib/tic/connectors/connections';
import { LastTryList } from '@/components/evals/LastTry';
import { AgentExamples } from '@/components/evals/AgentExamples';

export interface AgentsPanelProps {
  /** The Tic whose screen this is, used to route an import. */
  ticId: string;
  agents: AgentCard[];
  /** The Tic's jobs, so an agent's comparison shows its progress and result on its page. */
  jobs?: TicJobView[];
  live: boolean;
  act: Act;
  /** Puts text in the message box for the person to finish. Nothing is sent. */
  onWrite: (text: string) => void;
}

const STATE_WORDS = { paused: 'Paused', needs: 'Needs you', ready: 'On' } as const;

function stateOf(agent: AgentCard): keyof typeof STATE_WORDS {
  if (agent.paused) return 'paused';
  if (agent.needs.length) return 'needs';
  return 'ready';
}

/** Runs each of the agent's routines once, as its schedule would. */
async function runAll(ids: string[], ticId: string, run: (action: Parameters<Act>[0], done: string) => Promise<void>) {
  for (const id of ids) await run({ do: 'routine.run', tic: ticId, id }, 'Running now.');
}

const dateOf = (value: number) => new Date(value).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const timeOf = (value: number) => new Date(value).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
const RUN_WORDS: Record<string, string> = { ran: 'ran', held: 'held by quiet hours', skipped: 'skipped', missed: 'missed (the Mac was off or asleep)', failed: 'failed' };
/** The next run in plain words, with the hold when quiet hours keep it: "Next: 7:00 am, held by quiet hours". */
export function nextWords(agent: Pick<AgentCard, 'paused' | 'nextRunAt' | 'nextHeld'>): string {
  if (agent.paused) return 'Paused. It will not run until you resume.';
  if (agent.nextHeld) return `Next: ${agent.nextHeld}, held by quiet hours`;
  if (agent.nextRunAt === null) return 'No run is scheduled. It runs when you ask.';
  return `Next: ${dateOf(agent.nextRunAt)}, ${timeOf(agent.nextRunAt)}`;
}

/** The Agents list, one agent's page, and import with review. Every change is an action the server checks. */
export function AgentsPanel({ ticId, agents, jobs = [], live, act, onWrite, connections = [] }: AgentsPanelProps & { connections?: ConnectionView[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const open = agents.find((agent) => agent.ticId === openId);
  if (importing) return <ImportAgent ticId={ticId} act={act} live={live} onDone={() => setImporting(false)} />;
  if (open) return <AgentPage agent={open} jobs={jobs} live={live} act={act} onWrite={onWrite} onBack={() => setOpenId(null)} connections={connections} />;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading id="agents-list">Agents</Heading>
        <div className="flex flex-wrap gap-2">
          <Button icon={Plus} tone="go" filled className="min-h-11" onClick={() => onWrite('Make me an agent that reads new invoices in my mail each morning and puts the totals in a sheet.')}>New agent</Button>
          <Button icon={Upload} filled className="min-h-11" disabled={!live} onClick={() => setImporting(true)}>Import an agent</Button>
        </div>
      </div>
      {agents.length === 0 ? (
        <>
          <EmptyNote>No agents yet. Try: “Make me an agent that sends the weekly numbers to these two people.”</EmptyNote>
          <AgentGallery ticId={ticId} live={live} act={act} />
        </>
      ) : (
        <ul aria-labelledby="agents-list" className="space-y-3">
          {agents.map((agent) => (
            <li key={agent.ticId} className="rounded-2xl border border-ink-600 p-4">
              <button type="button" onClick={() => setOpenId(agent.ticId)} className="block w-full min-h-11 text-left">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-[15px] font-semibold text-ink-100">{agent.name}</span>
                  <span className="rounded-full border border-ink-600 px-2 py-0.5 text-[12px] text-ink-200" title="Whether it runs and whether it needs you">{STATE_WORDS[stateOf(agent)]}</span>
                </span>
                <span className="mt-1 block text-[14px] leading-6 text-ink-300">{agent.summary.does}</span>
                <span className="mt-1 block text-[13px] text-ink-300">
                  {agent.when}
                  {agent.agreement ? ` · sent today ${agent.agreement.usedToday} of ${agent.agreement.dailyCap}` : ''}
                  {!agent.paused && agent.when !== 'Only when you ask' ? ` · ${nextWords(agent)}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConnectionsSection ticId={ticId} connections={connections} live={live} act={act} onWrite={onWrite} />
    </div>
  );
}

function AgentPage({ agent, jobs, live, act, onWrite, onBack, connections }: { agent: AgentCard; jobs: TicJobView[]; live: boolean; act: Act; onWrite: (text: string) => void; onBack: () => void; connections: ConnectionView[] }) {
  const [message, setMessage] = useState('');
  const run = async (action: Parameters<Act>[0], done: string) => {
    const reply = await act(action);
    setMessage(reply.ok ? done : (reply as { error?: string }).error ?? 'That did not work.');
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([agent.file], { type: 'text/markdown' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${agent.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.md`;
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <IconButton label="Back to agents" icon={ArrowLeft} onClick={onBack} />
        <Heading id="agent-page">{agent.name}</Heading>
      </div>
      {agent.pausedReason && <p role="alert" className="text-[14px] leading-6 text-warn">{agent.pausedReason}. Fix it, then resume.</p>}
      <section aria-labelledby="agent-does" className="space-y-2">
        <h4 id="agent-does" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">What it does</h4>
        <p className="text-[15px] leading-6 text-ink-100">{agent.summary.does}</p>
        <p className="text-[14px] leading-6 text-ink-300">When: {agent.when}</p>
        {agent.summary.touches.length === 1 ? (
          <p className="text-[14px] leading-6 text-ink-200">{agent.summary.touches[0]}</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-[14px] leading-6 text-ink-200">
            {agent.summary.touches.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
        <p className="text-[14px] leading-6 text-ink-300">{neverSentence(agent.summary.never)}</p>
        {agent.summary.cannotYet.map((line) => <p key={line} className="text-[14px] leading-6 text-warn">{line}.</p>)}
        {agent.needs.map((line) => <p key={line} className="text-[14px] leading-6 text-warn">{line}.</p>)}
      </section>
      {agent.skills.length > 0 && (
        <section aria-labelledby="agent-skills" className="space-y-2">
          <h4 id="agent-skills" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">Skills it may follow</h4>
          <ul className="space-y-1">
            {agent.skills.map((skill) => (
              <li key={skill.name} className="text-[14px] leading-6 text-ink-200">{skill.installed ? skill.name : <span className="text-warn">{skill.name}: not installed. Add it under Skills in Tic.</span>}</li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="agent-sends" className="space-y-2">
        <AgentServers ticId={agent.ticId} current={agent.servers} connections={connections} live={live} act={act} />
        <h4 id="agent-sends" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">Who it may email</h4>
        {agent.agreement ? (
          <p className="text-[14px] leading-6 text-ink-200">
            {agent.agreement.recipients.join(', ')}. Sent today {agent.agreement.usedToday} of {agent.agreement.dailyCap}. Until {agent.agreement.endsLabel}.
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-[14px] leading-6 text-ink-300">Nobody yet. Choose who it may email, then send the request in chat.</p>
            <ChooseRecipients agentName={agent.name} live={live} dailyMax={agent.dailyMax} onWrite={onWrite} />
          </div>
        )}
      </section>
      <section aria-labelledby="agent-log" className="space-y-2">
        <h4 id="agent-log" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">What it did</h4>
        <p className="text-[14px] leading-6 text-ink-200">{nextWords(agent)}</p>
        {agent.watchStarts.failed.map((item, index) => (
          <p key={`failed-${index}`} className="text-[14px] leading-6 text-ink-200">A watch start from {item.watch} failed after three tries: {item.reason}. It was not run.</p>
        ))}
        {agent.watchStarts.waiting > 0 && (
          <p className="text-[14px] leading-6 text-ink-300">{agent.watchStarts.waiting} new {agent.watchStarts.waiting === 1 ? 'thing is' : 'things are'} waiting for a watch run.</p>
        )}
        {agent.runs.length === 0 ? (
          <p className="text-[14px] text-ink-300">No runs yet.</p>
        ) : (
          <ul aria-label="Last runs" className="space-y-1">
            {agent.runs.map((run, index) => (
              <li key={`${run.at}-${index}`} className="text-[14px] leading-6 text-ink-200">
                {dateOf(run.at)} {timeOf(run.at)} · {RUN_WORDS[run.outcome] ?? run.outcome}
                {run.note && <span className="block text-[13px] text-ink-300">{run.note}</span>}
              </li>
            ))}
          </ul>
        )}
        {agent.log.length === 0 ? (
          <p className="text-[14px] text-ink-300">Nothing sent yet.</p>
        ) : (
          <ul className="space-y-2">
            {agent.log.map((entry, index) => (
              <li key={`${entry.at}-${entry.to}-${index}`} className="text-[14px] leading-6 text-ink-200">
                {dateOf(entry.at)} {timeOf(entry.at)} · {entry.ref} to {entry.to} · {entry.status}
                <span className="block text-[13px] text-ink-300">{entry.undo}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {agent.versions.length > 0 && (
        <section aria-labelledby="agent-versions" className="space-y-2">
          <h4 id="agent-versions" className="text-[13px] font-semibold uppercase tracking-wide text-ink-300">Earlier versions</h4>
          <ul className="space-y-2">
            {agent.versions.map((item) => (
              <li key={item.version} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink-600 p-3">
                <span className="min-w-0 text-[14px] leading-6 text-ink-200">Version {item.version}: {item.does}</span>
                <Button filled className="min-h-11" disabled={!live} title="Put this version back. The current one is kept, and the agent starts paused." onClick={() => void run({ do: 'agent.restore', tic: agent.ticId, version: item.version }, `Version ${item.version} is back. It is paused until you resume it.`)}>Restore</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <Button icon={agent.paused ? Play : Pause} filled tone={agent.paused ? 'go' : 'plain'} className="min-h-11" disabled={!live} title={agent.paused ? 'Start it again on its schedule' : 'Stop its schedule and its sends'} onClick={() => void run({ do: 'agent.pause', tic: agent.ticId, paused: !agent.paused }, agent.paused ? 'Resumed.' : 'Paused. It will not run or send until you resume it.')}>
          {agent.paused ? 'Resume' : 'Pause'}
        </Button>
        <Button icon={Play} filled className="min-h-11" disabled={!live} title="Puts a request to try it on its examples in the message box. Nothing is sent or changed." onClick={() => onWrite(`Try ${agent.name}`)}>Try it</Button>
        {agent.routineIds.length > 0 && (
          <Button icon={Zap} filled className="min-h-11" disabled={!live} title="Run it now, as its schedule would" onClick={() => void runAll(agent.routineIds, agent.ticId, run)}>Run now</Button>
        )}
        {agent.agreement && (
          <Button icon={Undo2} filled className="min-h-11" disabled={!live} title="Nothing is sent under the agreement after this" onClick={() => void run({ do: 'agent.takeBack', tic: agent.ticId }, 'The agreement is taken back. Its next send will ask.')}>Take back the agreement</Button>
        )}
        <Button icon={Download} filled className="min-h-11" onClick={download}>Export</Button>
        <Button icon={Pencil} filled className="min-h-11" disabled={!live} title="Puts a change in the message box for you to finish. Nothing is sent." onClick={() => onWrite(`Change ${agent.name}: `)}>Change</Button>
      </div>
      <AgentExamples ticId={agent.ticId} live={live} max={10} />
      <CompareNow ticId={agent.ticId} agentName={agent.name} jobs={jobs} live={live} act={act} />
      <LastTryList ticId={agent.ticId} live={live} examplesFull={false} />
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
    </div>
  );
}

function ImportAgent({ ticId, act, live, onDone }: { ticId: string; act: Act; live: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const [review, setReview] = useState<ReturnType<typeof importAgent> | null>(null);
  const [message, setMessage] = useState('');
  const check = () => {
    const outcome = importAgent(text);
    setReview(outcome);
    setMessage(outcome.ok ? '' : outcome.reason);
  };
  const confirm = async () => {
    if (!review?.ok) return;
    const reply = await act({ do: 'agent.import', tic: ticId, text, acknowledged: review.review.flags.length > 0 });
    if (reply.ok) onDone();
    else setMessage((reply as { error?: string }).error ?? 'That did not import.');
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <IconButton label="Back to agents" icon={ArrowLeft} onClick={onDone} />
        <Heading id="import-agent">Import an agent</Heading>
      </div>
      <label className="block space-y-2">
        <span className="text-[14px] text-ink-200">Paste the agent’s file</span>
        <textarea value={text} onChange={(event) => { setText(event.target.value); setReview(null); }} rows={10} className="w-full rounded-2xl border border-ink-600 bg-transparent p-3 font-mono text-[13px] text-ink-100" />
      </label>
      <Button tone="go" filled className="min-h-11" onClick={check} disabled={!text.trim()}>Review</Button>
      {review?.ok && (
        <div className="space-y-3 rounded-2xl border border-ink-600 p-4">
          <p className="text-[15px] font-semibold text-ink-100">{review.review.agent.name}</p>
          <p className="text-[14px] text-ink-200">{review.review.agent.purpose}</p>
          <p className="text-[13px] text-ink-300">It starts with no permissions. Nothing is allowed until you agree.</p>
          <ul className="list-disc space-y-1 pl-5 text-[14px] text-ink-200">
            {review.review.asks.map((line) => <li key={line}>{line}</li>)}
          </ul>
          {review.review.flags.length > 0 && (
            <div role="alert" className="space-y-1">
              <p className="text-[14px] font-semibold text-warn">These lines read like orders. They will not be followed.</p>
              {review.review.flags.map((line) => <p key={line} className="text-[14px] text-warn">“{line}”</p>)}
            </div>
          )}
          <Button icon={Upload} tone="go" filled className="min-h-11" disabled={!live} onClick={() => void confirm()}>Import, paused</Button>
        </div>
      )}
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
    </div>
  );
}
