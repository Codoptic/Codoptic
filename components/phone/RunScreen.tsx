'use client';

import { answersOf } from '@/components/ui/FoldedAside';
import { whenIt } from '@/lib/code-space/wakeTime';
import { ArrowDown, AtSign, BellOff, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleAlert, CircleCheck, CircleDashed, CircleHelp, Ellipsis, FileDiff, History, Loader2, Mic, Moon, RotateCw, Send, Square, Sunrise, Target, ThumbsDown, ThumbsUp, Trash2, Wrench } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PictureButton, PictureTray } from '@/components/code-space/pictures/PictureTray';
import { usePictureDraft } from '@/components/code-space/pictures/pictureDraft';
import { useVoiceInput } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { Button, Dialog, IconButton } from '@/components/ui';
import { APP_COMMANDS, INIT_REQUEST, cdRequest, loopRequest, parseAppCommand, simplifyRequest, subtaskRequest } from '@/lib/code-space/client/appCommands';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { parseReviewCommand, reviewSourceOf } from '@/lib/code-space/client/reviewCommand';
import { parseAuditCommand } from '@/lib/code-space/client/auditCommand';
import { startPhoneAudit } from './ReviewSheet';
import { ReviewSheet, startPhoneReview } from './ReviewSheet';
import { AgentsDialog, DebugDialog, EvalReviewDialog, HooksDialog, KeybindingsDialog, SandboxDialog, StatusDialog } from '@/components/code-space/CommandDialogs';
import { isLimited } from '@/lib/code-space/goalLimit';
import type { Place, ProjectView } from './place';
import { FromMessageSheet, MessageActions, type FromMessage } from './MessageActions';
import { COPY_ROW, CopySheet, DecideRow, PLAN_ROW, PlanSheet } from './PlanSheet';
import { Queued } from './Queued';
import { GoalMission } from './GoalMission';
import { SessionSetup, MODES, shortModel, useAgents, type AgentPick, type Mode, type Setup } from './SetupSheet';
import { AgentMark } from '@/components/agents/AgentMark';
import { agentName } from '@/lib/agents/outside/types';
import { useSuggest } from './Suggest';
import type { ActResult, FeedItem, GoalProgress, NeedView, PlanStep, RecapLine, RunView } from '@/lib/remote/types';
import { runRecap, waitsFor, type RunRecap as Recap } from '@/lib/remote/runRecap';
import { brief, doing } from './brief';
import { ChangesSheet } from './ChangesSheet';
import { phoneTranscribe, requestId, send, type Line, type RunFeedState } from './connection';
import { MemoryStepUndo } from './MemoryStepUndo';
import type { Held } from './kept';
import { useDraft } from './useDraft';
import { useVisibleView, visibleStyle } from './viewport';
import { TasksRow, TasksSheet, useTasks } from './Tasks';
import { LineState, Waiting } from './parts';
import { RunRecapCard, markSeen, seenUntil } from './RunRecap';
import { FileButton, FileTray, useFileDraft } from './FileDraft';
import { AttachedFiles } from '@/components/shared/AttachedFiles';
import { SessionMenu } from './SessionMenu';
import { SideQuestion } from './SideQuestion';
import { useEarlier } from './useEarlier';
import { JournalSheet, latestStage, useJournal } from './Journal';
import { ScreenPane, ScreenPeek } from '@/components/screen/ScreenPane';
import { Counts, Diff, lasted, money, ReadAloud, StateWord, tokens, useNow, Words } from './parts';

const NEAR = 96;
/** A message stops at this length; from COUNT_FROM the person sees how much room is left. */
const MESSAGE_MAX = 8_000;
const COUNT_FROM = 7_000;
/** This close to the top, the run before is read. */
const EARLIER_AT = 240;
const ALL_STEPS = 'codoptic:phone-all-steps';

/** One tap, one message. The person's bubble shows `say`; the fuller instruction goes to the agent as a note. */
const WHILE_WORKING = [
  { label: 'What are you doing?', say: 'What are you doing now, and what is left?', note: 'Answer in two or three plain sentences: what you are doing right now, why, and what is left. Then go on with the work.' },
  { label: 'Test it now', say: 'Run the tests now.', note: 'Tell me the result in one sentence, and fix what your changes broke.' },
] as const;
const WHEN_ENDED = [
  { label: 'Explain the changes', say: 'Explain the changes.', note: 'Explain what you changed and why, in plain words, file by file and shortly. Do not change anything.' },
  { label: 'Test it', say: 'Run the tests.', note: 'Run the project’s tests and tell me the result. If something fails, explain why before you change anything.' },
] as const;

/** `held` is the app's queue of messages waiting for the line: this screen shows its own and sends new ones into it. */
export function RunScreen({ run, feed, needs, live, line, heardAt, held, onHold, onDiscard, onRetry, onBack, onGone, onNeed, onSaid, onGo = () => undefined }: { onGo?: (place: Place) => void; run: RunView | null; feed: RunFeedState; needs: NeedView[]; live: boolean; line: Line; heardAt: number | null; held: Held[]; onHold: (runId: string, sessionId: string, text: string) => void; onDiscard: (sessionId: string) => void; onRetry: () => void; onBack: () => void; onGone: () => void; onNeed: (need: NeedView) => void; onSaid: (result: ActResult) => void }) {
  const now = useNow(1_000);
  const view = useVisibleView();
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [behind, setBehind] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [changes, setChanges] = useState(false);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [hooksOpen, setHooksOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [evalOpen, setEvalOpen] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  const [recapLines, setRecapLines] = useState<RecapLine[] | null>(null);
  // The loop journal of the conversation: its latest stage shows under the title, and the table opens with a tap.
  const rounds = useJournal(feed.runId, live);
  const stage = latestStage(rounds);
  const [settling, setSettling] = useState<'plan' | 'copy' | null>(null);
  const [journal, setJournal] = useState(false);
  const [from, setFrom] = useState<FromMessage | null>(null);
  const [usage, setUsage] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  // Chosen for the next message of a session that has stopped. Blank keeps what it used.
  const [chosen, setChosen] = useState<Partial<Setup>>({});
  // The agent for the next message: undefined keeps the saved one, null is Codoptic's own.
  const [chosenAgent, setChosenAgent] = useState<AgentPick | null | undefined>(undefined);
  const agents = useAgents(settingUp);
  const [working, setWorking] = useState(false);
  const lastItem = feed.items.at(-1);
  const progress = `${feed.items.length}:${lastItem?.id ?? ''}:${lastItem?.text.length ?? 0}:${run?.updatedAt ?? 0}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (run?.state !== 'working') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [run?.state, progress]);
  const tasks = useTasks(feed.runId, live);
  const [screen, setScreen] = useState(false);
  const turn = needs.find((need) => need.yours)?.id;
  // Asked to do something on the page: opening the run puts it in their hands, with nothing more to find.
  useEffect(() => { if (turn) setScreen(true); }, [turn]);
  const [text, setText] = useState('');
  /** The newest reply whose suggested messages were used, typed over or sent: its suggestions go. */
  const [spentFollowUps, setSpentFollowUps] = useState<string | null>(null);
  const lastReply = [...feed.items].reverse().find((item) => item.kind === 'agent');
  const followUpsId = lastReply?.id ?? null;
  const followUpsShown = !run?.live && lastReply?.followUps?.length && spentFollowUps !== followUpsId ? lastReply.followUps : null;
  const rate = (rating: 'good' | 'bad' | 'clear', reason?: string) => void act({ do: 'rate', runId: feed.runId, rating, ...(reason ? { reason } : {}) });
  const sessionId = run?.sessionId ?? feed.runId;
  const mine = held.filter((item) => item.sessionId === sessionId);
  const [all, setAll] = useState(false);
  useEffect(() => setAll(localStorage.getItem(ALL_STEPS) === '1'), []);
  const [recap, setRecap] = useState<Recap | null>(null);
  const decided = useRef<string | null>(null);
  // The card is decided once per open, from what came after the last look. Watching the run moves that look on, so it never shows.
  useEffect(() => {
    if (!feed.loaded || feed.missing || decided.current === feed.runId) return;
    decided.current = feed.runId;
    // A run this phone has never had open is not news: there is no look to measure from.
    const since = seenUntil(feed.runId);
    setRecap(since ? runRecap(feed.items, since, waitsFor(needs)) : null);
  }, [feed.loaded, feed.missing, feed.runId, feed.items, needs]);
  useEffect(() => {
    if (!feed.loaded || feed.missing || document.visibilityState !== 'visible') return;
    const newest = feed.items.reduce((latest, item) => Math.max(latest, item.at), 0);
    if (newest) markSeen(feed.runId, newest);
  }, [feed.loaded, feed.missing, feed.runId, feed.items]);
  const setup: Setup = { mode: (run?.mode as Mode) ?? 'code', model: '', ...chosen };
  const shownAgent: AgentPick | null = chosenAgent !== undefined ? chosenAgent : run?.agent ? { id: run.agent } : null;
  const items = useMemo(() => (all ? feed.items : brief(feed.items)), [all, feed.items]);
  const earlier = useEarlier(feed.runId, box);
  const readMore = useRef(earlier.read);
  useEffect(() => { readMore.current = earlier.read; });
  const hasEarlier = Boolean(run?.earlier) && feed.loaded && earlier.more;
  // A short run leaves room above it: what came before fills it without being asked for.
  useEffect(() => {
    const el = box.current;
    if (el && hasEarlier && earlier.state === 'idle' && el.scrollHeight <= el.clientHeight + EARLIER_AT) void readMore.current();
  }, [hasEarlier, earlier.state, items]);
  const writing = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pictures = usePictureDraft();
  const attached = useFileDraft();
  const names = useMemo(() => [...pictures.items, ...attached.items].map((item) => item.name), [pictures.items, attached.items]);
  const { kept, forget } = useDraft(`run:${feed.runId}`, text, setText, names);
  const voice = useVoiceInput(useCallback((words: string) => setText((now) => addWords(now, words)), []), phoneTranscribe);
  // New lines are followed only while the reader is at the end. Someone reading further up is never moved.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (following.current) el.scrollTop = el.scrollHeight;
    else setBehind(true);
  }, [items]);

  // The box is as tall as its words, up to a few lines.
  useLayoutEffect(() => {
    const el = writing.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [text]);

  const toEnd = () => {
    following.current = true;
    setBehind(false);
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const result = await send('act', body);
    setBusy(false);
    if (result.ok) onSaid(result);
    else setError(result.said);
    return result.ok;
  };
  // A picture or file can go without words, as in any chat.
  const ready = Boolean(text.trim()) || pictures.items.length > 0 || attached.items.length > 0;
  const sendable = ready && (live || (!pictures.items.length && !attached.items.length));
  const suggest = useSuggest({ projectId: run?.projectId, text, setText, box: writing, app: [{ name: 'review', description: 'Reviewers check a change, then a checker rules on each finding', argumentHint: '[branch or #PR] [--base parent]', aliases: ['code-review', 'security-review'] }, ...APP_COMMANDS] });
  const projectAt = (view: ProjectView) => run?.projectId && onGo({ tab: 'sessions', run: null, project: { id: run.projectId, name: run.project, view } });
  const lastAnswers = feed.items.filter((item) => item.kind === 'agent');
  /** The app's own commands act here and are never sent as words. False: it is a message after all. */
  const command = async (words: string): Promise<boolean> => {
    const found = parseAppCommand(words, suggest.commands.map((item) => item.name));
    if (!found || !run) return false;
    const { name, rest } = found;
    const ask = (request: string, more: Record<string, unknown> = {}) => act({ do: 'say', runId: feed.runId, text: request, ...more });
    const settings = (page: NonNullable<Place['settings']>) => onGo({ tab: 'more', run: null, settings: page });
    switch (name) {
      case 'btw': setAsking(true); break;
      case 'tasks': setWorking(true); break;
      case 'agents': setAgentsOpen(true); break;
      case 'hooks': setHooksOpen(true); break;
      case 'status': setStatusOpen(true); break;
      case 'sandbox': setSandboxOpen(true); break;
      case 'keybindings': setKeysOpen(true); break;
      case 'debug': setDebugOpen(true); break;
      case 'eval-review': setEvalOpen(true); break;
      case 'doctor': settings('health'); break;
      case 'subtask': if (rest) await ask(subtaskRequest(rest)); else setError('Say what the helper should do: /subtask <job>'); break;
      case 'compact': await act({ do: 'compact', runId: feed.runId, ...(rest ? { focus: rest.slice(0, 500) } : {}) }); break;
      case 'context': case 'usage': setUsage(true); break;
      case 'recap': {
        setRecapOpen(true);
        setRecapLines(null);
        const answer = await fetch('/api/phone/recap?since=1').catch(() => null);
        const body = answer?.ok ? await answer.json().catch(() => null) as { lines?: RecapLine[] } | null : null;
        setRecapLines(body?.lines ?? []);
        break;
      }
      case 'clear':
        history.pushState(null, '', `/phone?new=1&project=${encodeURIComponent(run.projectId ?? run.project)}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
        break;
      case 'resume': onBack(); break;
      case 'help': setMenu(true); break;
      case 'rename': {
        if (!rest) { setMenu(true); break; }
        const result = await send('act', { do: 'rename', sessionId: run.sessionId, title: rest.slice(0, 200) });
        if (result.ok) onSaid(result); else setError(result.said);
        break;
      }
      case 'branch':
        // Like the Mac: a name branches from the latest finished reply and names the new session. Nothing is sent as a message.
        if (rest) await act({ do: 'fork', runId: feed.runId, name: rest.slice(0, 200) });
        else if (/^\/fork(?:\s|$)/.test(words.trim())) await act({ do: 'fork', runId: feed.runId });
        else setFrom({ kind: 'branch', runId: feed.runId, text: rest });
        break;
      case 'rewind': setFrom({ kind: 'edit', runId: feed.runId, text: feed.items.find((item) => item.kind === 'you')?.text ?? '' }); break;
      case 'export': await share(rest); break;
      case 'copy': {
        const answer = lastAnswers.at(-Math.max(1, Number(rest) || 1));
        if (!answer) setError('There is no answer to copy yet.');
        else await navigator.clipboard.writeText(answer.text).then(() => onSaid({ ok: true, said: 'Copied.' }), () => setError('This browser did not allow copying.'));
        break;
      }
      case 'diff': setChanges(true); break;
      case 'plan': if (run.live) setError('Stop the work first, then plan.'); else if (rest) await ask(rest, { mode: 'plan' }); else setChosen({ ...chosen, mode: 'plan' }); break;
      case 'init': await ask(INIT_REQUEST); break;
      case 'simplify': await ask(simplifyRequest(rest)); break;
      case 'loop': { const request = loopRequest(rest); if (request) await ask(request); else setError('Say what to repeat: /loop 5m check the deploy'); break; }
      case 'memory': projectAt('files'); break;
      case 'cd': {
        if (!rest) { setError('Name the worktree or the folder this run left: /cd <id or folder>'); break; }
        await ask(cdRequest(rest));
        break;
      }
      case 'add-dir': {
        if (!rest) { setError('Name the folder: /add-dir <path>'); break; }
        const answer = await fetch(`/api/phone/runs/${encodeURIComponent(feed.runId)}/dirs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: rest }) }).catch(() => null);
        const body = answer ? await answer.json().catch(() => null) as { said?: string; error?: string } | null : null;
        if (answer?.ok) onSaid({ ok: true, said: body?.said ?? 'Folder added.' });
        else setError(body?.error ?? 'That folder could not be added. Check that it still exists, then try again.');
        break;
      }
      case 'model': case 'thinking': case 'effort': if (run.live) setError('The model can change once the work stops.'); else setSettingUp(true); break;
      case 'permissions': case 'config': onGo({ tab: 'more', run: null }); break;
      case 'mcp': case 'skills': settings('tools'); break;
      case 'schedule': settings('schedules'); break;
      case 'stop': if (run.live) setStopping(true); else setError('It is not working now.'); break;
    }
    return true;
  };
  const share = async (rest = '') => {
    const json = /\.json$/i.test(rest) || /^json$/i.test(rest);
    const file = await fetch(`/api/phone/runs/${encodeURIComponent(feed.runId)}/export${json ? '?as=json' : ''}`).then((answer) => (answer.ok ? (answer.json() as Promise<{ name: string; text: string }>) : null)).catch(() => null);
    if (!file) return setError('The session could not be read. Try again.');
    const made = new File([file.text], file.name, { type: json ? 'application/json' : 'text/markdown' });
    if (navigator.canShare?.({ files: [made] })) return void navigator.share({ files: [made], title: file.name }).catch(() => undefined);
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(made), download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  const say = async () => {
    const audit = parseAuditCommand(text);
    if (audit && run?.projectId) {
      if ('error' in audit) {
        setError(audit.error);
        return;
      }
      setError(null);
      const started = await startPhoneAudit({ projectId: run.projectId, scope: audit.scope });
      if ('id' in started) {
        onSaid({ ok: true, said: 'The audit is running. Its report is in Reviews.' });
        setReviewId(started.id);
      } else setError(started.error);
      setText('');
      forget();
      return;
    }
    const review = parseReviewCommand(text);
    if (review && run?.projectId && !pictures.items.length && !attached.items.length) {
      setError(null);
      const started = await startPhoneReview({ projectId: run.projectId, source: reviewSourceOf(review), ...(review.focus ? { focus: review.focus } : {}), ...(review.fix ? { fix: true as const } : {}), ...(run.model ? { model: run.model } : {}) });
      if ('id' in started) {
        onSaid({ ok: true, said: 'The review is running.' });
        setReviewId(started.id);
      } else setError(started.error);
      setText('');
      forget();
      return;
    }
    if (text.startsWith('/') && live && !pictures.items.length && !attached.items.length) {
      setError(null);
      if (await command(text)) {
        setText('');
        return forget();
      }
    }
    // Words wait for the line. Pictures and files need it now, so they are not held.
    if (!live) {
      if (pictures.items.length || attached.items.length) return setError('Pictures and files go once your Mac is back. Words can be sent now.');
      onHold(feed.runId, sessionId, text.trim());
      setText('');
      forget();
      return toEnd();
    }
    if (await act({ do: 'say', runId: feed.runId, text: text.trim() || 'See what I attached.', ...(pictures.items.length ? { images: pictures.toRequest() } : {}), ...(attached.items.length ? { files: attached.toRequest() } : {}), ...(run?.live ? {} : { ...(chosen.mode ? { mode: chosen.mode } : {}), ...(chosen.model ? { model: chosen.model } : {}), ...(chosen.effort !== undefined ? { effort: chosen.effort } : {}), ...(chosenAgent !== undefined && setup.mode === 'code' ? { agent: chosenAgent } : {}) }) })) {
      setText('');
      setChosen({});
      setChosenAgent(undefined);
      forget();
      pictures.clear();
      attached.clear();
      toEnd();
    }
  };

  const files = feed.items.some((item) => item.kind === 'file') || Boolean(run?.filesChanged);
  return (
    <div style={visibleStyle(view)} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <header className="shrink-0 border-b border-ink-700 pb-2 pl-1 pr-2 pt-[max(6px,env(safe-area-inset-top))]">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Back" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold leading-5 text-ink-100">{run?.title ?? 'Session'}</h1>
            <p className="flex items-center gap-2 text-[13px] leading-5 text-ink-400">
              <LineState line={line} heardAt={heardAt} onRetry={onRetry} />
              {run && <StateWord state={run.state} needsLook={run.needsLook} />}
              <span className="truncate">{run ? `${run.project}, ${lasted((run.endedAt ?? now) - run.startedAt)}` : ''}</span>
              {run?.agent && <span className="inline-flex shrink-0 items-center gap-1 text-ink-300"><AgentMark agent={run.agent} size={14} />{agentName(run.agent)}</span>}
              {mine.length > 0 && <span className="shrink-0 text-warn">{mine.length} held</span>}
              {run?.ownCopy && <span className="shrink-0">In its own copy</span>}
            </p>
          </div>
        {stage && <button type="button" onClick={() => setJournal(true)} className="ml-11 inline-flex min-h-11 items-center text-[13px] text-ink-300 underline underline-offset-2">Stage: {stage}</button>}
          {files && <IconButton icon={FileDiff} label="Changed files" tone="change" className="!h-11 !w-11" onClick={() => setChanges(true)} />}
          {run?.live && <IconButton icon={Square} label="Stop the work" tone="stop" className="!h-11 !w-11" disabled={!live} onClick={() => setStopping(true)} />}
          {run && <IconButton icon={Ellipsis} label="More" className="!h-11 !w-11" onClick={() => setMenu(true)} />}
        </div>
        {feed.loaded && !feed.missing && <Progress goal={feed.goal} live={run?.live ?? false} plan={feed.plan} now={run?.state === 'working' ? doing(feed.items) : null} usage={run ? <Usage run={run} now={now} /> : null} all={all} onAll={() => { localStorage.setItem(ALL_STEPS, all ? '0' : '1'); setAll(!all); }} />}
      </header>

      <div ref={box} onScroll={(event) => { const el = event.currentTarget; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR; if (following.current && behind) setBehind(false); if (hasEarlier && earlier.state === 'idle' && el.scrollTop < EARLIER_AT) void earlier.read(); }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {!feed.loaded && <Waiting what="This session" onRetry={onRetry} />}
        {feed.missing && (
          <div role="alert" className="flex flex-col items-start gap-3">
            <p className="text-ink-300">This session is not on this Mac any more. Go back to your sessions, or start a new one.</p>
            <Button onClick={onBack}>Back to sessions</Button>
          </div>
        )}
        {hasEarlier && (
          <div className="flex min-h-11 items-center justify-center pb-2 text-sm text-ink-400" role="status">
            {earlier.state === 'reading' ? <><Loader2 size={16} aria-hidden className="mr-2 motion-safe:animate-spin" />Earlier messages…</> : <IconButton icon={earlier.state === 'failed' ? RotateCw : History} className="!h-11 !w-11" tone={earlier.state === 'failed' ? 'warn' : 'plain'} label={earlier.state === 'failed' ? 'Try again' : 'Earlier messages'} tip={earlier.state === 'failed' ? 'Load earlier messages again' : 'Earlier messages'} onClick={() => void earlier.read()} />}
          </div>
        )}
        {earlier.parts.map((part) => part.items.length > 0 && (
          <section key={part.runId} aria-label="Earlier">
            <When at={part.items[0]!.at} />
            <ol className="space-y-4">{withRun(all ? part.items : brief(part.items), part.runId, true).map(({ item, runId }) => <Item key={item.id} item={item} short runId={runId} shotRun={part.runId} busy={!live || Boolean(run?.live)} onFrom={setFrom} />)}</ol>
          </section>
        ))}
        {earlier.parts.some((part) => part.items.length) && items[0] && <When at={items[0].at} />}
        {recap && <RunRecapCard recap={recap} />}
        <ol className="space-y-4" aria-label="What happened">
          {withRun(items, feed.runId, !run?.live).map(({ item, runId, answered, last }, index) => <Item key={item.id} item={item} short={!all && !answered && index < items.length - 2} runId={run?.canSay ? runId : undefined} shotRun={feed.runId} busy={!live || Boolean(run?.live)} onFrom={setFrom} onRate={last && run && !run.live ? rate : undefined} />)}
        </ol>
        {run?.state === 'working' && feed.loaded && <p role="status" className="mt-4 flex items-center gap-2 text-sm text-ink-400"><span aria-hidden className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" />{takingAWhile ? 'The model is taking a while. You can stop it.' : <>Working{run.model ? ` with ${run.model.split('/').pop()}` : ''}</>}</p>}
        {run?.state === 'blocked' && <p role="status" className="mt-4 text-sm leading-5 text-warn">{run.note ?? 'The model is not answering. Codoptic keeps trying.'}</p>}
      </div>

      {behind && (
        <div className="pointer-events-none relative h-0">
          <IconButton icon={ArrowDown} filled tone="go" className="pointer-events-auto absolute bottom-3 left-1/2 !h-11 !w-11 -translate-x-1/2 rounded-full shadow-lg" label="Latest" tip="Latest" onClick={toEnd} />
        </div>
      )}

      <footer className="shrink-0 space-y-2 border-t border-ink-700 bg-ink-900 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2.5">
        {run?.wake && (
          <div className="flex items-center gap-2 rounded-xl border border-ink-700 px-3 py-1.5">
            <Moon size={20} aria-hidden className="shrink-0 text-ink-400" />
            <span className="min-w-0 flex-1 text-sm leading-5"><span className="block font-medium text-ink-100">{run.wake.line ?? `Wakes ${whenIt(run.wake)}`}</span><span className="line-clamp-2 text-ink-400">{run.wake.reason}</span></span>
            <IconButton icon={Sunrise} label="Wake now" tone="go" className="!h-11 !w-11" disabled={!live || busy} onClick={() => void act({ do: 'wake', runId: feed.runId, on: true })} />
            <IconButton icon={BellOff} label="Don’t wake it" tone="stop" className="!h-11 !w-11" disabled={!live || busy} onClick={() => void act({ do: 'wake', runId: feed.runId, on: false })} />
          </div>
        )}
        {run?.live && run.screen && !screen && <ScreenPeek address={`/api/phone/runs/${encodeURIComponent(feed.runId)}/screen`} onOpen={() => setScreen(true)} />}
        {needs.map((need) => (
          <button key={need.id} type="button" onClick={() => (need.yours ? setScreen(true) : onNeed(need))} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-warn/60 bg-warn/10 px-4 py-2 text-left active:bg-warn/20">
            <CircleAlert size={20} aria-hidden className="shrink-0 text-warn" />
            <span className="min-w-0 flex-1"><span className="block font-semibold text-ink-100">{need.message.headline}</span><span className="block truncate text-sm text-ink-300">{need.message.detail?.split('\n')[0] ?? need.message.body?.split('\n')[0]}</span></span>
            <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-400" />
          </button>
        ))}
        {error && <p role="alert" className="px-1 text-sm text-danger">{error}</p>}
        {run?.planReady && !needs.length && <DecideRow {...PLAN_ROW} onOpen={() => setSettling('plan')} />}
        {run?.toMerge && run.canSay && !run.planReady && !needs.length && <DecideRow {...COPY_ROW} onOpen={() => setSettling('copy')} />}
        {run?.live && run.queued && <Queued items={run.queued} disabled={!live || busy} onAct={(body) => act({ do: 'queued', runId: feed.runId, ...body })} />}
        {(tasks.running.length > 0 || tasks.finished.length > 0) && <TasksRow count={tasks.running.length} finished={tasks.finished.length} onOpen={() => setWorking(true)} />}
        {mine.length > 0 && <p role="status" className="flex items-center justify-between gap-2 px-1 text-sm leading-5 text-warn"><span>{mine.length === 1 ? '1 message' : `${mine.length} messages`} waiting. {live ? 'Sending now.' : 'Sent once your Mac is back.'}</span><IconButton icon={Trash2} tone="stop" className="!h-11 !w-11 shrink-0" label="Discard waiting messages" tip="Drop the messages that have not been sent" onClick={() => onDiscard(sessionId)} /></p>}
        {suggest.list}
        {run?.canSay && live && !needs.length && !suggest.list && (!text || !run.live) && feed.loaded && (
          <div className="-mx-3 flex gap-2 overflow-x-auto px-3 [scrollbar-width:none]">
            {!run.live && <button type="button" aria-haspopup="dialog" aria-label={`How it works from here: ${MODES.find((item) => item.id === setup.mode)?.label}, ${shownAgent ? agentName(shownAgent.id) : setup.model || run.model || 'same model'}`} onClick={() => setSettingUp(true)} className="inline-flex min-h-11 max-w-[60vw] shrink-0 items-center gap-1.5 rounded-full border border-ink-600 pl-4 pr-3 text-sm text-ink-200 active:bg-ink-800"><span className="truncate">{MODES.find((item) => item.id === setup.mode)?.label}{shownAgent ? `, ${agentName(shownAgent.id)}` : setup.model || run.model ? `, ${shortModel(setup.model || run.model!)}` : ''}</span><ChevronDown size={14} aria-hidden className="shrink-0 text-ink-400" /></button>}
            {!text && !run.live && followUpsShown?.map((label) => <Quick key={label} label={label} disabled={busy} onClick={() => { setText(label); setSpentFollowUps(followUpsId); writing.current?.focus(); }} />)}
            {!text && (run.live ? WHILE_WORKING.map(({ label, say: words, note }) => ({ label, words, note })) : WHEN_ENDED.map(({ label, say: words, note }) => ({ label, words, note }))).map(({ label, words, note }) => <Quick key={label} label={label} disabled={busy} onClick={() => void act({ do: 'say', runId: feed.runId, text: words, ...(note ? { note } : {}) }).then((ok) => ok && toEnd())} />)}
            {run.live && <Quick label="Stop after this step" disabled={busy} onClick={() => void act({ do: 'finish', runId: feed.runId })} />}
          </div>
        )}
        {voice.problem && voice.state === 'idle' && <p role="alert" className="px-1 text-sm text-danger">{voice.problem}</p>}
        {run?.canSay && <PictureTray items={pictures.items} error={pictures.error} busy={pictures.busy} onRemove={pictures.remove} />}
        {run?.canSay && <FileTray items={attached.items} error={attached.error} busy={attached.busy} onRemove={attached.remove} />}
        {run && (run.canSay ? voice.state !== 'idle' ? <VoiceBar voice={voice} touch /> : (
          <form className="rounded-[22px] border border-ink-600 bg-ink-950 focus-within:border-accent" onSubmit={(event) => { event.preventDefault(); setSpentFollowUps(followUpsId); if (sendable && !busy) void say(); }}>
            <label className="block">
              <span className="sr-only">Message to the agent</span>
              <textarea ref={writing} value={text} onChange={(event) => { setText(event.target.value); if (event.target.value) setSpentFollowUps(followUpsId); suggest.setCaret(event.target.selectionStart); }} onSelect={(event) => suggest.setCaret(event.currentTarget.selectionStart)} rows={1} maxLength={MESSAGE_MAX} placeholder={!live ? 'Write now, sent when back' : run.live ? 'Message' : 'What next?'} className="block max-h-40 min-h-11 w-full resize-none bg-transparent px-4 pb-1 pt-3 text-base leading-6 text-ink-100 !outline-none [field-sizing:content] placeholder:text-ink-500" />
            </label>
            {text.length >= COUNT_FROM && <p className="px-4 pb-1 text-right text-[13px] leading-5 text-ink-400">{text.length.toLocaleString('en-AU')} of {MESSAGE_MAX.toLocaleString('en-AU')}</p>}
            <div className="flex items-center px-1 pb-1">
              <button type="button" aria-label="Commands and skills" title="Commands and skills" disabled={busy} onClick={() => suggest.open('/')} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-semibold text-ink-200 active:bg-ink-800 disabled:opacity-40">/</button>
              <button type="button" aria-label="Point at a file" title="Point at a file" disabled={!live || busy || !run.projectId} onClick={() => suggest.open('@')} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-200 active:bg-ink-800 disabled:opacity-40"><AtSign size={20} aria-hidden /></button>
              <PictureButton touch busy={pictures.busy} disabled={!live} count={pictures.items.length} onAdd={(picked) => void pictures.add(picked)} />
              <FileButton touch busy={attached.busy} disabled={!live} count={attached.items.length} onAdd={(picked) => void attached.add(picked)} />
              <span className="flex-1" />
              {/* One place for the thumb: speak while the box is empty, send once it has words. */}
              {!ready && !busy ? <button type="button" aria-label="Speak your message" disabled={!live} onClick={voice.start} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-200 active:bg-ink-800 disabled:opacity-40"><Mic size={20} aria-hidden /></button> :
              <button type="submit" aria-label={busy ? 'Sending' : live ? 'Send' : 'Send when back'} disabled={busy || !sendable} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent disabled:opacity-40">{busy ? <Loader2 size={18} aria-hidden className="animate-spin" /> : <Send size={18} aria-hidden />}</button>}
            </div>
          </form>
        ) : !needs.length && <p className="px-1 text-sm text-ink-400">This session has moved on. Open it again from the list.</p>)}
      </footer>

      {screen && (
        <div role="dialog" aria-modal="true" aria-label="Live screen" className="fixed inset-0 z-40 flex flex-col bg-ink-900 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]">
          <div className="flex shrink-0 items-center gap-1 pl-1"><button type="button" autoFocus aria-label="Back to the session" onClick={() => setScreen(false)} className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button><h2 className="text-base font-semibold text-ink-100">Screen</h2></div>
          <ScreenPane touch address={`/api/phone/runs/${encodeURIComponent(feed.runId)}/screen`} />
        </div>
      )}
      {stopping && (
        <Dialog title="Stop this work?" onClose={() => setStopping(false)} actions={<div className="flex w-full gap-3"><Button className="flex-1" onClick={() => setStopping(false)}>Keep going</Button><Button icon={Square} tone="stop" filled className="flex-1" busy={busy} disabled={!live} onClick={() => void act({ do: 'stop', runId: feed.runId }).then(() => setStopping(false))}>Stop the run</Button></div>}>
          <p className="text-base leading-6">Files it has already written stay as they are. You can carry on in the same conversation later.</p>
        </Dialog>
      )}
      {changes && <ChangesSheet runId={feed.runId} canSay={Boolean(run?.canSay)} live={live} onClose={() => setChanges(false)} onSaid={onSaid} onReview={(id) => { setChanges(false); setReviewId(id); }} />}
      {reviewId && <ReviewSheet id={reviewId} onClose={() => setReviewId(null)} />}
      {settling === 'plan' && <PlanSheet runId={feed.runId} live={live} onClose={() => setSettling(null)} onSaid={onSaid} />}
      {settling === 'copy' && <CopySheet runId={feed.runId} live={live} onClose={() => setSettling(null)} onSaid={onSaid} />}
      {journal && <JournalSheet rounds={rounds} onClose={() => setJournal(false)} />}
      {menu && run && <SessionMenu run={run} live={live} onProject={(view) => projectAt(view)} onShare={() => void share()} onAside={() => setAsking(true)} onClose={() => setMenu(false)} onSaid={onSaid} onGone={onGone} />}
      {asking && <SideQuestion runId={feed.runId} live={live} onClose={() => setAsking(false)} />}
      {from && <FromMessageSheet from={from} live={live} onClose={() => setFrom(null)} onSaid={onSaid} />}
      {settingUp && run && <SessionSetup setup={setup} model={run.model} agents={agents} agent={shownAgent} onAgent={setChosenAgent} onChange={(next) => setChosen((was) => ({ ...was, ...next }))} onClose={() => setSettingUp(false)} />}
      {usage && run && <Dialog title="Usage" onClose={() => setUsage(false)}><p className="text-base leading-6 text-ink-200">{usageText(run, now)}</p></Dialog>}
      {recapOpen && <Dialog title="Recap" onClose={() => setRecapOpen(false)}>{recapLines === null ? <p className="text-base text-ink-400">Looking…</p> : recapLines.length === 0 ? <p className="text-base text-ink-400">Nothing has finished or asked for you yet.</p> : <ul className="divide-y divide-ink-700">{recapLines.map((line) => <li key={line.runId}><button type="button" className="flex min-h-12 w-full items-center py-2 text-left text-base text-ink-100" onClick={() => { setRecapOpen(false); onGo({ tab: 'sessions', run: line.runId }); }}>{line.text}</button></li>)}</ul>}</Dialog>}
      {working && <TasksSheet runId={feed.runId} tasks={tasks.running} finished={tasks.finished} team={tasks.team} live={live} onClose={() => setWorking(false)} onSaid={onSaid} reload={tasks.reload} />}
      {agentsOpen && <AgentsDialog projectId={run?.projectId} onClose={() => setAgentsOpen(false)} />}
      {hooksOpen && <HooksDialog projectId={run?.projectId} onClose={() => setHooksOpen(false)} />}
      {statusOpen && <StatusDialog projectId={run?.projectId} model={run?.model} title={run?.title} running={live} onClose={() => setStatusOpen(false)} />}
      {sandboxOpen && <SandboxDialog phone onClose={() => setSandboxOpen(false)} />}
      {keysOpen && <KeybindingsDialog onClose={() => setKeysOpen(false)} />}
      {debugOpen && <DebugDialog projectId={run?.projectId} model={run?.model} title={run?.title} running={live} onClose={() => setDebugOpen(false)} />}
      {evalOpen && <EvalReviewDialog projectId={run?.projectId} onClose={() => setEvalOpen(false)} />}
    </div>
  );
}

/** When a part of the conversation began. */
function When({ at }: { at: number }) {
  return <p className="py-4 text-center text-[13px] text-ink-400">{new Date(at).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p>;
}

/** One line: time, turns and tokens. The cost is shown only when it is not zero, and always as an estimate. */
export function usageText(run: Pick<RunView, 'startedAt' | 'endedAt' | 'turns' | 'tokens' | 'usd'>, now: number): string {
  const cost = run.usd && run.usd > 0 ? `, about ${money(run.usd)} (estimate)` : '';
  return `Usage: ${lasted((run.endedAt ?? now) - run.startedAt)}, ${run.turns} ${run.turns === 1 ? 'turn' : 'turns'}, ${tokens(run.tokens)} tokens${cost}`;
}

function Usage({ run, now }: { run: RunView; now: number }) {
  // Nothing to say before the first turn.
  if (!run.turns) return null;
  return <p className="px-3 pb-1 text-sm leading-5 text-ink-300">{usageText(run, now)}</p>;
}

/** Spoken words go after what is already written. */
export const addWords = (now: string, words: string): string => (now.trim() ? `${now.trimEnd()} ${words}` : words).slice(0, 8_000);

/** Good and bad under a finished reply. Bad may carry a short reason. Every target is 44 px. */
function PhoneReplyRating({ mark, onRate, children }: { mark?: FeedItem['mark']; onRate: (rating: 'good' | 'bad' | 'clear', reason?: string) => void; /** The reply's other buttons, on the same row. */ children?: React.ReactNode }) {
  const [asking, setAsking] = useState(false);
  const [words, setWords] = useState(mark?.reason ?? '');
  const good = mark?.rating === 'good';
  const bad = mark?.rating === 'bad';
  return (
    <div className="-ml-2 mt-1">
      <div className="flex">
        <button type="button" aria-label="Good reply" aria-pressed={good} title={good ? 'Good reply. Tap to clear' : 'Good reply'} onClick={() => { setAsking(false); onRate(good ? 'clear' : 'good'); }} className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-300 active:bg-ink-800 aria-pressed:text-accent-cool"><ThumbsUp size={20} aria-hidden /></button>
        <button type="button" aria-label="Bad reply" aria-pressed={bad} title={bad ? 'Bad reply. Tap to clear' : 'Bad reply'} onClick={() => { if (bad) { setAsking(false); onRate('clear'); return; } setWords(mark?.reason ?? ''); setAsking(true); onRate('bad'); }} className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-300 active:bg-ink-800 aria-pressed:text-danger"><ThumbsDown size={20} aria-hidden /></button>
        {children}
      </div>
      {asking && (
        <form className="mt-1 space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-3" onSubmit={(event) => { event.preventDefault(); setAsking(false); onRate('bad', words.trim() || undefined); }}>
          <label className="block text-[13px] leading-5 text-ink-300">What was wrong? Optional. Kept with this reply.
            <textarea value={words} maxLength={500} rows={2} onChange={(event) => setWords(event.target.value)} className="mt-1 block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3 py-2 text-base leading-6 text-ink-100" />
          </label>
          <button type="submit" className="min-h-11 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent">Save</button>
        </form>
      )}
      {!asking && bad && mark?.reason && <p className="mt-1 px-1 text-[13px] leading-5 text-ink-300"><span className="text-ink-400">Your reason: </span>{mark.reason}</p>}
    </div>
  );
}

function Quick({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return <button type="button" disabled={disabled} onClick={onClick} className="min-h-11 shrink-0 rounded-full border border-ink-600 px-4 text-sm text-ink-200 active:bg-ink-800 disabled:opacity-50">{label}</button>;
}

/** Where the run is: how much of its plan is done, what it is doing now, and the rest of the plan one tap away. */
function Progress({ goal, live, plan, now, usage, all, onAll }: { usage: React.ReactNode; goal?: GoalProgress; live: boolean; plan: PlanStep[]; now: string | null; all: boolean; onAll: () => void }) {
  const done = plan.filter((step) => step.done).length;
  const next = plan.find((step) => !step.done);
  if (!plan.length && !now && !goal) return <>{usage}</>;
  return (
    <details className="group pl-3 pr-1">
      <summary className="flex min-h-11 cursor-pointer flex-col justify-center before:!hidden">
        {plan.length > 0 && <span role="progressbar" aria-label="Plan" aria-valuemin={0} aria-valuemax={plan.length} aria-valuenow={done} className="mb-1.5 mt-1 block h-1 overflow-hidden rounded-full bg-ink-700"><span className="block h-full rounded-full bg-accent-cool transition-[width] duration-300" style={{ width: `${(done / plan.length) * 100}%` }} /></span>}
        <span className="flex min-h-8 items-center gap-2 text-sm leading-5">
          {plan.length > 0 && <span className="shrink-0 tabular-nums text-ink-400">{done} of {plan.length}</span>}
          <span className="min-w-0 flex-1 truncate text-ink-200">{now ?? (next ? `Next: ${next.text}` : plan.length ? 'Every step is done' : GOAL_WORDS[goal?.status ?? ''] ?? 'The goal')}</span>
          <ChevronDown size={18} aria-hidden className="shrink-0 text-ink-400 transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="max-h-[45dvh] overflow-y-auto pb-2 pr-2">
        {goal && <Goal goal={goal} live={live} />}
        <ol className="space-y-2 py-2" aria-label="Plan">
          {plan.map((step) => (
            <li key={step.id} className={`flex gap-2 text-sm leading-5 ${step === next ? 'font-medium text-ink-100' : step.done ? 'text-ink-400' : 'text-ink-300'}`}>
              {step.done ? <CircleCheck size={16} aria-label="Done" className="mt-0.5 shrink-0 text-accent-cool" /> : <CircleDashed size={16} aria-label={step === next ? 'Next' : 'To do'} className={`mt-0.5 shrink-0 ${step === next ? 'text-accent' : 'text-ink-500'}`} />}
              {step.text}
            </li>
          ))}
        </ol>
        {usage}
        <label className="flex min-h-11 items-center gap-3 text-sm text-ink-200"><input type="checkbox" checked={all} onChange={onAll} className="!h-5 !w-5" />Show every step the agent takes</label>
      </div>
    </details>
  );
}

const GOAL_WORDS: Record<string, string> = { active: 'Working towards the goal', waiting: 'Waiting for you', asleep: 'Asleep, wakes by itself', met: 'The goal is met', stopped: 'Stopped before the goal', out_of_time: 'Out of time', stalled: 'Stuck before the goal', failed: 'Ended before the goal' };

/** The finish line the person set: how it stands, what the last check found, and how much of its time is used. */
function Goal({ goal, live }: { goal: GoalProgress & { outageMs?: number }; live: boolean }) {
  const now = useNow(30_000);
  // The Mac counts at each check; the minutes since then are added here.
  const used = Math.min(goal.maxMs, goal.usedMs + (live && goal.status === 'active' ? Math.max(0, now - goal.at) : 0));
  const tone = goal.status === 'met' ? 'text-accent-cool' : goal.status === 'active' ? 'text-accent' : 'text-warn';
  return (
    <section aria-label="Goal" className="space-y-1.5 border-b border-ink-700 py-2 text-sm leading-5">
      <p className="flex items-start gap-2"><Target size={16} aria-hidden className={`mt-0.5 shrink-0 ${tone}`} /><span><span className={`font-medium ${tone}`}>{GOAL_WORDS[goal.status] ?? 'Goal'}. </span><span className="text-ink-400">{isLimited(goal.maxMs) ? `${lasted(used)} of ${lasted(goal.maxMs)} used` : `${lasted(used)} of work`}, {goal.checks === 0 ? 'never checked' : goal.checks === 1 ? 'checked once' : `checked ${goal.checks} times`}{(goal.outageMs ?? 0) > 60_000 ? `, waited ${Math.round((goal.outageMs ?? 0) / 60_000)} min for the model, not counted` : ''}.</span></span></p>
      <p className="line-clamp-4 break-words pl-6 text-ink-200">{goal.condition}</p>
      {goal.status !== 'met' && (goal.note ?? goal.lastReason) && <p className="line-clamp-4 break-words pl-6 text-ink-400">{goal.note ?? `Last check: ${goal.lastReason}`}</p>}
      {goal.mission && <GoalMission mission={goal.mission} worked={lasted(used)} doing={goal.note ?? GOAL_WORDS[goal.status] ?? 'The goal'} />}
    </section>
  );
}

/** Which items a person can go back to or branch from: the message a run began with, and the last answer it gave. */
function withRun(items: FeedItem[], runId: string, ended: boolean): Array<{ item: FeedItem; runId?: string; /** The last thing said before a turn ended: shown whole. */ answered: boolean; /** The run's final reply, the only one a mark is kept for. */ last: boolean }> {
  const answers = answersOf(items.map((item) => ({ id: item.id, said: item.kind === 'you' || item.kind === 'end' ? 'person' as const : item.kind === 'agent' ? 'agent' as const : 'other' as const })));
  const answer = ended ? items.findLast((item) => item.kind === 'agent') : undefined;
  return items.map((item, index) => ({ item, answered: ended && answers.has(item.id), last: item === answer, ...((index === 0 && item.kind === 'you' && item.id === 'i1') || item === answer ? { runId } : {}) }));
}

function Item({ item, short, runId, shotRun, busy = false, onFrom = () => undefined, onRate }: { item: FeedItem; short?: boolean; runId?: string; shotRun?: string; busy?: boolean; onFrom?: (from: FromMessage) => void; onRate?: (rating: 'good' | 'bad' | 'clear', reason?: string) => void }) {
  switch (item.kind) {
    case 'you': return (
      <li className="ml-8 space-y-1.5">
        {item.files && <AttachedFiles files={item.files} route="/api/phone/attachment" />}
        <div className="ml-auto w-fit max-w-full break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-base leading-6 text-ink-100 [&_p]:whitespace-pre-wrap"><span className="sr-only">You: </span>{item.text.length > 700 ? <Long text={item.text} /> : <Words text={item.text} asTyped />}</div>
        {item.note && <p className="ml-auto w-fit max-w-full break-words px-1 text-right text-[13px] leading-5 text-ink-400">With this: {item.note}</p>}
        <div className="-mr-2 flex justify-end"><MessageActions text={item.text} mine runId={runId} sessionRunId={shotRun} busy={busy} files={item.files?.length} onFrom={onFrom} /></div>
      </li>
    );
    case 'agent': {
      const actions = <><ReadAloud text={item.text} /><MessageActions text={item.text} mine={false} runId={runId} sessionRunId={shotRun} busy={busy} onFrom={onFrom} /></>;
      return (
        <li>
          {short && item.text.length > 280 ? <Said text={item.text} /> : <Words text={item.text} />}
          {onRate ? <PhoneReplyRating mark={item.mark} onRate={onRate}>{actions}</PhoneReplyRating> : <div className="-ml-2 mt-1 flex">{actions}</div>}
        </li>
      );
    }
    case 'steps': {
      const steps = item.steps ?? [];
      const failed = steps.filter((step) => step.state === 'failed').length;
      const running = steps.find((step) => step.state === 'running');
      return (
        <li>
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm leading-5 text-ink-300">
              {running ? <Loader2 size={16} aria-hidden className="shrink-0 text-accent motion-safe:animate-spin" /> : <Wrench size={16} aria-hidden className="shrink-0 text-ink-500" />}
              <span className="min-w-0 flex-1 truncate">{running?.label ?? (steps.length === 1 ? steps[0]!.label : `${steps.length} steps, last: ${item.text}`)}</span>
              {failed > 0 && <span className="shrink-0 text-danger">{failed} failed</span>}
            </summary>
            <ol className="space-y-1 pb-2 pl-6">
              {steps.map((step) => (
                <li key={step.id} className="text-sm leading-5 text-ink-300">
                  {step.detail ? <details><summary className="min-h-7 cursor-pointer break-words">{step.state === 'failed' && <span className="text-danger">Failed: </span>}{step.label}</summary><pre className="my-1 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-ink-850 p-2.5 font-mono text-[13px] [overflow-wrap:anywhere]">{step.detail}</pre></details> : <span className="block min-h-7 break-words">{step.label}</span>}
                </li>
              ))}
            </ol>
          </details>
          {/* Outside the folded list: a memory just saved or forgotten can be taken back without opening the steps. */}
          {runId && steps.map((step) => (step.undo ? <MemoryStepUndo key={`undo:${step.undo.token}`} runId={runId} undo={step.undo} /> : null))}
        </li>
      );
    }
    case 'file': return (
      <li><details className="overflow-hidden rounded-xl border border-ink-700">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm"><FileDiff size={16} aria-hidden className="shrink-0 text-accent-warm" /><span className="min-w-0 flex-1 truncate text-left font-mono text-[13px] text-ink-200" dir="rtl"><bdi>{item.text}</bdi></span><Counts added={item.added} removed={item.removed} /></summary>
        {item.detail && <div className="max-h-[50dvh] overflow-y-auto border-t border-ink-700"><Diff text={item.detail} /></div>}
      </details></li>
    );
    case 'check': return (
      <li><details className="rounded-xl border border-ink-700">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm">{item.tone === 'good' ? <CircleCheck size={16} aria-hidden className="shrink-0 text-accent-cool" /> : <CircleAlert size={16} aria-hidden className={`shrink-0 ${item.tone === 'bad' ? 'text-danger' : 'text-ink-400'}`} />}<span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink-200">{item.text}</span><span className={`shrink-0 ${item.tone === 'good' ? 'text-accent-cool' : item.tone === 'bad' ? 'text-danger' : 'text-ink-400'}`}>{item.tone === 'good' ? 'passed' : item.tone === 'bad' ? 'failed' : 'skipped'}</span></summary>
        {item.detail && <pre className="max-h-[50dvh] overflow-auto whitespace-pre-wrap border-t border-ink-700 p-3 font-mono text-[13px] leading-5 text-ink-300 [overflow-wrap:anywhere]">{item.detail}</pre>}
      </details></li>
    );
    default: {
      const tone = item.tone === 'good' ? 'text-accent-cool' : item.tone === 'bad' ? 'text-danger' : item.tone === 'wait' ? 'text-warn' : 'text-ink-400';
      return <li className={`text-sm leading-5 ${tone} ${item.kind === 'end' ? 'border-t border-ink-700 pt-3 font-medium' : ''}`}>{item.text}{item.shot && shotRun && <img src={`/api/phone/runs/${encodeURIComponent(shotRun)}/shot?id=${encodeURIComponent(item.shot)}`} alt={item.text} className="mt-2 max-h-[50dvh] w-full rounded-xl object-contain" />}{item.detail && <span className="mt-1 block font-normal text-ink-300">{item.detail}</span>}</li>;
    }
  }
}

/** Something the agent said earlier, down to its first lines. */
function Said({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <>{open ? <Words text={text} /> : <div className="line-clamp-3"><Words text={text} /></div>}<IconButton icon={open ? ChevronUp : ChevronDown} className="!h-11 !w-11" label={open ? 'Show less' : 'Show all'} tip={open ? 'Show less' : 'Show all'} aria-expanded={open} onClick={() => setOpen(!open)} /></>;
}

function Long({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <>{open ? <Words text={text} asTyped /> : <div className="line-clamp-3"><Words text={text} asTyped /></div>}<IconButton icon={open ? ChevronUp : ChevronDown} className="mt-1 !h-11 !w-11" label={open ? 'Show less' : 'Show all'} tip={open ? 'Show less' : 'Show all'} aria-expanded={open} onClick={() => setOpen(!open)} /></>;
}
