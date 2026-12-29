'use client';

import { effortFromSavedThinking, effortLabel } from '@/lib/agent/providers/effort';
import { AtSign, ChevronDown, ChevronLeft, Check, Copy, Folder, GitBranch, ListChecks, Loader2, MessageCircleQuestion, Mic, Plus, RotateCw, Send, Sparkles, SquareCode, Target, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AgentMark } from '@/components/agents/AgentMark';
import { PictureButton, PictureTray } from '@/components/code-space/pictures/PictureTray';
import { usePictureDraft } from '@/components/code-space/pictures/pictureDraft';
import { useVoiceInput } from '@/components/code-space/voice/useVoiceInput';
import { VoiceBar } from '@/components/code-space/voice/VoiceBar';
import { Dialog, IconButton, Segmented, Switch } from '@/components/ui';
import { agentName, type AgentId } from '@/lib/agents/outside/types';
import { PHONE_MODELS } from '@/lib/remote/options';
import type { ActResult, PhoneProject } from '@/lib/remote/types';
import { Access } from './Access';
import { phoneTranscribe, send, type Line } from './connection';
import { FileButton, FileTray, useFileDraft } from './FileDraft';
import { FolderSheet } from './FolderSheet';
import { keep, keptAt } from './kept';
import { LineState, Words } from './parts';
import { addWords } from './RunScreen';
import { addressOf } from './place';
import { useDraft } from './useDraft';
import { AgentList, AgentModelList, ModeList, ModelList, MODES, ROW, shortModel, useAgents, usePhoneEffortDefault, type AgentPick, type Setup } from './SetupSheet';
import { useSuggest } from './Suggest';
import { parseReviewCommand, reviewSourceOf } from '@/lib/code-space/client/reviewCommand';
import { APP_COMMANDS, parseAppCommand } from '@/lib/code-space/client/appCommands';
import { startPhoneAudit, startPhoneReview } from './ReviewSheet';
import { parseAuditCommand } from '@/lib/code-space/client/auditCommand';
import { DebugDialog, EvalReviewDialog, KeybindingsDialog, SandboxDialog } from '@/components/code-space/CommandDialogs';
import { useVisibleView, visibleStyle } from './viewport';

interface Branch { name: string; current: boolean; remote?: string; elsewhere?: string }
const NEW_SESSION_COMMANDS = [
  { name: 'review', description: 'Reviewers check a change, then a checker rules on each finding', argumentHint: '[branch or #PR] [--base parent]', aliases: ['code-review', 'security-review'] },
  ...APP_COMMANDS.filter((command) => command.name === 'sandbox' || command.name === 'keybindings' || command.name === 'debug' || command.name === 'eval-review'),
];
const STOPS = [{ id: '0', label: 'When done' }, { id: '4', label: '4 h' }, { id: '24', label: '1 day' }, { id: '168', label: '1 week' }] as const;
/**
 * A new session looks like any other: an empty conversation with the message box at the bottom. Where it works and how sit in
 * small buttons above the box, each with an answer already chosen, so writing and sending is enough.
 */
export function NewSession({ live, full, policy = 'auto', line, heardAt, onRetry, onBack, onStarted, onSaid, onReview }: { live: boolean; full: boolean; policy?: 'auto' | 'manual'; line: Line; heardAt: number | null; onRetry: () => void; onBack: () => void; onStarted: (runId: string) => void; onSaid: (result: ActResult) => void; onReview?: (id: string) => void }) {
  const view = useVisibleView();
  const [projects, setProjects] = useState<PhoneProject[] | null>(null);
  const [project, setProject] = useState<PhoneProject | null>(null);
  const [text, setText] = useState('');
  const [setup, setSetup] = useState<Setup>({ mode: 'code', model: '' });
  // The Mac's default effort, shown until this phone picks one.
  const macEffort = usePhoneEffortDefault();
  const shownEffort = setup.effort ?? macEffort;
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [evalOpen, setEvalOpen] = useState(false);
  const [goal, setGoal] = useState(false);
  // 0: no limit, it ends when the goal is met.
  const [hours, setHours] = useState(0);
  const [branches, setBranches] = useState<Branch[]>([]);
  // Null keeps the branch the Mac is on.
  const [branch, setBranch] = useState<{ name: string; create: boolean } | null>(null);
  const [ownCopy, setOwnCopy] = useState(false);
  // Null is Codoptic's own agent. Another one works only in mode code.
  const [agent, setAgent] = useState<AgentPick | null>(null);
  const agents = useAgents(true);
  const [sheet, setSheet] = useState<'folder' | 'branch' | 'mode' | 'agent' | 'model' | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const pictures = usePictureDraft();
  const files = useFileDraft();
  const names = useMemo(() => [...pictures.items, ...files.items].map((item) => item.name), [pictures.items, files.items]);
  const { kept, forget } = useDraft('new', text, setText, names);
  const voice = useVoiceInput(useCallback((words: string) => setText((now) => addWords(now, words)), []), phoneTranscribe);

  const load = useCallback(() => {
    setError(null);
    fetch('/api/phone/projects').then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error()))).then((value: { projects: PhoneProject[] }) => {
      // ?new=1&project=&q= fills this in and starts nothing: the person reads it and sends it.
      const asked = new URLSearchParams(location.search);
      const linked = asked.get('new') === '1';
      const named = linked ? value.projects.find((item) => item.id === asked.get('project') || item.name === asked.get('project')) : undefined;
      if (linked) {
        const words = asked.get('q');
        if (words) setText(words.slice(0, 8_000));
        history.replaceState(null, '', addressOf({ tab: 'new', run: null }));
      }
      setProjects(value.projects);
      setProject((now) => named ?? now ?? value.projects[0] ?? null);
    }, () => setError('Your projects could not be loaded.'));
  }, []);
  useEffect(() => {
    const last = keptAt<Setup>('setup');
    if (last && MODES.some((item) => item.id === last.mode)) setSetup({ mode: last.mode, model: (PHONE_MODELS as readonly string[]).includes(last.model) ? last.model : '', effort: effortFromSavedThinking((last as { thinking?: boolean }).thinking, last.effort) ?? 'off' });
    load();
  }, [load]);
  // Back on line after the first try failed: no need to ask for it.
  useEffect(() => { if (live && !projects) load(); }, [live, projects, load]);
  // Nothing chosen on this phone yet: start from the defaults kept in Settings.
  useEffect(() => {
    if (keptAt<Setup>('setup')) return;
    fetch('/api/phone/settings/models').then((answer) => (answer.ok ? answer.json() : null)).then((value: { defaults?: { model: string } } | null) => { if (value?.defaults && !keptAt<Setup>('setup')) setSetup((now) => ({ ...now, model: value.defaults!.model as Setup['model'] })); }, () => undefined);
  }, []);
  const change = (next: Partial<Setup>) => setSetup((now) => { const value = { ...now, ...next }; keep('setup', value); return value; });

  const id = project?.id;
  useEffect(() => {
    setBranches([]);
    setBranch(null);
    setOwnCopy(false);
    if (!id) return;
    const stop = new AbortController();
    const read = <T,>(what: string, use: (value: T) => void) => void fetch(`/api/phone/${what}?project=${encodeURIComponent(id)}`, { signal: stop.signal }).then((answer) => (answer.ok ? answer.json() : null)).then((value: T | null) => { if (value && !stop.signal.aborted) use(value); }, () => undefined);
    read<{ branches?: Branch[] }>('branches', (value) => setBranches(value.branches ?? []));
    return () => stop.abort();
  }, [id]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 200)}px`;
  }, [text]);

  const suggest = useSuggest({ projectId: id, text, setText, box, app: NEW_SESSION_COMMANDS });
  const mode = MODES.find((item) => item.id === setup.mode)!;
  const current = branches.find((item) => item.current);
  // An own copy stacks on the branch picked, when that is not the one the folder is on.
  const stackOn = ownCopy && branch && !branch.create && branch.name !== current?.name ? branch.name : undefined;
  const blocked = setup.mode === 'ask' && pictures.items.length > 0;
  const outside = agent && setup.mode === 'code' ? agent : null;
  const picked = outside ? agents?.find((item) => item.id === outside.id) : undefined;
  const ready = Boolean(text.trim()) || names.length > 0;
  const begin = async () => {
    const words = text.trim() || 'See what I attached.';
    const app = parseAppCommand(words);
    if (app?.name === 'sandbox' || app?.name === 'keybindings' || app?.name === 'debug') {
      if (app.name === 'sandbox') setSandboxOpen(true);
      if (app.name === 'keybindings') setKeysOpen(true);
      if (app.name === 'debug') setDebugOpen(true);
      setText('');
      forget();
      return;
    }
    if (!project) return setSheet('folder');
    if (app?.name === 'eval-review') {
      setEvalOpen(true);
      setText('');
      forget();
      return;
    }
    const audit = parseAuditCommand(words);
    if (audit) {
      if ('error' in audit) {
        setError(audit.error);
        return;
      }
      setSending(words);
      setError(null);
      const started = await startPhoneAudit({ projectId: project.id, scope: audit.scope });
      setSending(null);
      if ('id' in started) {
        onSaid({ ok: true, said: 'The audit is running. Its report is in Reviews.' });
        onReview?.(started.id);
        setText('');
        forget();
      } else setError(started.error);
      return;
    }
    const review = parseReviewCommand(words);
    if (review && !pictures.items.length && !files.items.length) {
      setSending(words);
      setError(null);
      const started = await startPhoneReview({ projectId: project.id, source: reviewSourceOf(review), ...(review.focus ? { focus: review.focus } : {}), ...(review.fix ? { fix: true as const } : {}), ...(setup.model ? { model: setup.model } : {}) });
      setSending(null);
      if ('id' in started) {
        onSaid({ ok: true, said: 'The review is running.' });
        onReview?.(started.id);
        setText('');
        forget();
      } else setError(started.error);
      return;
    }
    setSending(words);
    setError(null);
    const result = await send('start', {
      project: project.id, prompt: words, mode: setup.mode,
      ...(ownCopy ? { ownCopy, ...(stackOn ? { copyFrom: stackOn } : {}) } : branch ? { branch } : {}),
      ...(goal && setup.mode === 'code' ? { goal, ...(hours ? { hours } : {}) } : {}),
      ...(pictures.items.length ? { images: pictures.toRequest() } : {}),
      ...(files.items.length ? { files: files.toRequest() } : {}),
      // Another agent takes its own model and effort; Codoptic's model and thinking do not go with it.
      ...(outside ? { agent: { id: outside.id, ...(outside.model ? { model: outside.model } : {}), ...(outside.effort ? { effort: outside.effort } : {}) } } : {}),
      ...(setup.model && !outside ? { model: setup.model } : {}),
      ...(outside || setup.effort === undefined ? {} : { effort: setup.effort }),
    });
    if (!result.ok) {
      setSending(null);
      return setError(result.said);
    }
    forget();
    if (result.runId) onStarted(result.runId);
  };

  return (
    <div style={visibleStyle(view)} className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <header className="flex shrink-0 items-center gap-1 border-b border-ink-700 pb-2 pl-1 pr-4 pt-[max(6px,env(safe-area-inset-top))]">
        <button type="button" aria-label="Back" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-ink-100">New session</h1>
        <LineState line={line} heardAt={heardAt} onRetry={onRetry} />
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-4">
        {sending !== null ? (
          <>
            <div className="ml-auto w-fit max-w-[calc(100%-2rem)] break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-base leading-6 text-ink-100 [&_p]:whitespace-pre-wrap"><span className="sr-only">You: </span><Words text={sending} asTyped /></div>
            {names.length > 0 && <p className="mt-1.5 text-right text-sm text-ink-400">{names.join(', ')}</p>}
            <p role="status" className="mt-4 flex items-center gap-2 text-sm text-ink-400"><span aria-hidden className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" />Starting</p>
          </>
        ) : !suggest.list && (
          <div className="m-auto max-w-[30ch] text-center">
            <p className="text-xl font-semibold leading-7 text-ink-100">What should we work on?</p>
            <p className="mt-1 text-base leading-6 text-ink-400">{project ? `In ${project.name}` : projects ? 'Choose a folder to start.' : ''}</p>
          </div>
        )}
      </div>

      <footer className="shrink-0 space-y-2 border-t border-ink-700 bg-ink-900 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2.5">
        {sending === null && suggest.list}
        {error && <p role="alert" className="flex flex-wrap items-center gap-2 px-1 text-sm leading-5 text-danger">{error}{!projects && <IconButton icon={RotateCw} className="!h-11 !w-11" tone="warn" label="Try again" tip="Load the projects again" onClick={load} />}</p>}
        {blocked && <p role="alert" className="px-1 text-sm leading-5 text-warn">Ask does not take pictures. Choose Code or Plan to send them.</p>}
        {kept.length > 0 && !names.length && <p className="px-1 text-sm leading-5 text-warn">Attached before: {kept.join(', ')}. Attach them again to send them.</p>}
        {voice.problem && voice.state === 'idle' && <p role="alert" className="px-1 text-sm text-danger">{voice.problem}</p>}
        <div className="-mx-3 flex gap-2 overflow-x-auto px-3 [scrollbar-width:none]" role="group" aria-label="Where and how it works">
          <Chip icon={Folder} label="Folder" value={project?.name ?? (projects ? 'Choose' : '…')} disabled={!projects || sending !== null} onClick={() => setSheet('folder')} />
          {branches.length > 0 && <Chip icon={ownCopy ? Copy : GitBranch} label="Branch" value={ownCopy ? (stackOn ? `Stacked on ${stackOn}` : 'Own copy') : branch?.name ?? current?.name ?? 'Branch'} disabled={sending !== null} onClick={() => setSheet('branch')} />}
          <Chip icon={goal && setup.mode === 'code' ? Target : mode.icon} label="Mode" value={goal && setup.mode === 'code' ? 'Until done' : mode.label} disabled={sending !== null} onClick={() => setSheet('mode')} />
          {setup.mode === 'code' && <Chip mark={agent?.id ?? 'codoptic'} label="Agent" value={agentName(agent?.id ?? 'codoptic')} disabled={sending !== null} onClick={() => setSheet('agent')} />}
          {outside
            ? <Chip icon={Sparkles} label="Model" value={`${outside.model ? shortModel(outside.model) : 'Default'}${outside.effort ? `, ${outside.effort}` : ''}`} disabled={sending !== null} onClick={() => setSheet('model')} />
            : <Chip icon={Sparkles} label="Model" value={`${setup.model ? shortModel(setup.model) : 'Default'}${shownEffort === 'off' ? '' : `, ${effortLabel(shownEffort, 'freerouter', setup.model).toLowerCase()} effort`}`} disabled={sending !== null} onClick={() => setSheet('model')} />}
        </div>
        <PictureTray items={pictures.items} error={pictures.error} busy={pictures.busy} onRemove={pictures.remove} />
        <FileTray items={files.items} error={files.error} busy={files.busy} onRemove={files.remove} />
        {voice.state !== 'idle' ? <VoiceBar voice={voice} touch /> : (
          <form className="rounded-[22px] border border-ink-600 bg-ink-950 focus-within:border-accent" onSubmit={(event) => { event.preventDefault(); if (ready && live && !blocked && sending === null) void begin(); }}>
            <label className="block">
              <span className="sr-only">Message to the agent</span>
              <textarea ref={box} value={sending === null ? text : ''} disabled={sending !== null} onChange={(event) => { setText(event.target.value); suggest.setCaret(event.target.selectionStart); }} onSelect={(event) => suggest.setCaret(event.currentTarget.selectionStart)} rows={1} maxLength={8_000} placeholder={live ? 'Message' : 'Write now, send when your Mac is back'} className="block max-h-[200px] min-h-11 w-full resize-none bg-transparent px-4 pb-1 pt-3 text-base leading-6 text-ink-100 !outline-none placeholder:text-ink-400" />
            </label>
            <div className="flex items-center px-1 pb-1">
              <button type="button" aria-label="Commands and skills" title="Commands and skills" disabled={!project || sending !== null} onClick={() => suggest.open('/')} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-semibold text-ink-200 active:bg-ink-800 disabled:opacity-40">/</button>
              <button type="button" aria-label="Point at a file" title="Point at a file" disabled={!project || sending !== null} onClick={() => suggest.open('@')} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-200 active:bg-ink-800 disabled:opacity-40"><AtSign size={20} aria-hidden /></button>
              <PictureButton touch busy={pictures.busy} disabled={sending !== null} count={pictures.items.length} onAdd={(picked) => void pictures.add(picked)} />
              <FileButton touch busy={files.busy} disabled={sending !== null} count={files.items.length} onAdd={(picked) => void files.add(picked)} />
              <span className="flex-1" />
              {!ready && sending === null ? <button type="button" aria-label="Speak your message" disabled={!live} onClick={voice.start} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-ink-200 active:bg-ink-800 disabled:opacity-40"><Mic size={20} aria-hidden /></button> :
              <button type="submit" aria-label={sending !== null ? 'Starting' : 'Send'} disabled={!live || blocked || sending !== null} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent disabled:opacity-40">{sending !== null ? <Loader2 size={18} aria-hidden className="motion-safe:animate-spin" /> : <Send size={18} aria-hidden />}</button>}
            </div>
          </form>
        )}
      </footer>

      {sheet === 'folder' && projects && <FolderSheet projects={projects} chosen={project?.id ?? ''} live={live} onClose={() => setSheet(null)} onChoose={(next) => { setProject(next); setProjects((now) => [next, ...(now ?? []).filter((item) => item.id !== next.id)]); setSheet(null); setError(null); }} />}
      {sheet === 'branch' && <BranchSheet branches={branches} branch={branch} ownCopy={ownCopy} onClose={() => setSheet(null)} onBranch={(next) => { setBranch(next); if (!ownCopy) setOwnCopy(false); setSheet(null); }} onOwnCopy={setOwnCopy} />}
      {sandboxOpen && <SandboxDialog phone onClose={() => setSandboxOpen(false)} />}
      {keysOpen && <KeybindingsDialog onClose={() => setKeysOpen(false)} />}
      {debugOpen && <DebugDialog projectId={project?.id} model={setup.model || undefined} onClose={() => setDebugOpen(false)} />}
      {evalOpen && <EvalReviewDialog projectId={project?.id} onClose={() => setEvalOpen(false)} />}
      {sheet === 'mode' && (
        <Dialog title="Mode" onClose={() => setSheet(null)}>
          <div className="space-y-4">
            <ModeList mode={setup.mode} onMode={(mode) => change({ mode })} />
            {setup.mode === 'code' && (
              <div className="space-y-2 border-t border-ink-700 pt-4">
                <Switch label="Keep going until it is done" hint="A second check decides when the goal is met." checked={goal} onChange={setGoal} />
                {goal && <Segmented label="Longest working time" value={String(hours) as (typeof STOPS)[number]['id']} options={STOPS} onChange={(value) => setHours(Number(value))} className="w-full" />}
              </div>
            )}
            <div className="border-t border-ink-700 pt-4"><Access full={full} policy={policy} live={live} onSaid={onSaid} /></div>
          </div>
        </Dialog>
      )}
      {sheet === 'agent' && (
        <Dialog title="Agent" onClose={() => setSheet(null)}>
          <AgentList agents={agents} chosen={agent?.id ?? null} onChoose={(id) => { setAgent(id ? { id } : null); setSheet(null); }} />
        </Dialog>
      )}
      {sheet === 'model' && (
        <Dialog title={outside ? agentName(outside.id) : 'Model'} onClose={() => setSheet(null)}>
          {outside ? (
            picked ? <AgentModelList view={picked} model={outside.model} effort={outside.effort} onChange={(next) => setAgent({ id: outside.id, ...next })} /> : <p className="text-base text-ink-400">Checking…</p>
          ) : (
            <ModelList setup={setup} first="Default" hint="as on your Mac" onChange={change} onChosen={() => setSheet(null)} />
          )}
        </Dialog>
      )}
    </div>
  );
}

function Chip({ icon: Icon, mark, label, value, disabled, onClick }: { icon?: LucideIcon; mark?: AgentId; label: string; value: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-haspopup="dialog" aria-label={`${label}: ${value}`} disabled={disabled} onClick={onClick} className="inline-flex min-h-11 max-w-[52vw] shrink-0 items-center gap-1.5 rounded-full border border-ink-600 pl-3 pr-2.5 text-sm text-ink-200 active:bg-ink-800 disabled:opacity-50">
      {mark ? <AgentMark agent={mark} size={16} /> : Icon && <Icon size={16} aria-hidden className="shrink-0 text-accent" />}<span className="truncate">{value}</span><ChevronDown size={14} aria-hidden className="shrink-0 text-ink-400" />
    </button>
  );
}

function BranchSheet({ branches, branch, ownCopy, onBranch, onOwnCopy, onClose }: { branches: Branch[]; branch: { name: string; create: boolean } | null; ownCopy: boolean; onBranch: (next: { name: string; create: boolean } | null) => void; onOwnCopy: (on: boolean) => void; onClose: () => void }) {
  const [find, setFind] = useState('');
  const words = find.trim();
  const shown = branches.filter((item) => item.name.toLowerCase().includes(words.toLowerCase()));
  const isNew = Boolean(words) && !branches.some((item) => item.name === words);
  return (
    <Dialog title="Branch" onClose={onClose}>
      <div className="space-y-4">
        <Switch label="Work in its own copy" hint="On a new branch, beside your files. Merge it when you like it." checked={ownCopy} onChange={onOwnCopy} />
        {/* With an own copy, a branch picked here is what the copy starts from; the project folder does not move. */}
        <div className="space-y-2 border-t border-ink-700 pt-4">
            <input value={find} maxLength={200} autoCapitalize="none" autoCorrect="off" onChange={(event) => setFind(event.target.value)} aria-label="Find or name a branch" placeholder="Find, or name a new one" className="h-11 w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100 placeholder:text-ink-400" />
            <ul className="-mx-2">
              {isNew && !ownCopy && <li><button type="button" onClick={() => onBranch({ name: words, create: true })} className={ROW}><Plus size={20} aria-hidden className="shrink-0 text-accent" /><span className="min-w-0 truncate text-base text-ink-100">Create {words}</span></button></li>}
              {shown.map((item) => {
                const on = branch ? !branch.create && branch.name === item.name : item.current;
                return (
                  <li key={`${item.remote ?? ''}:${item.name}`}><button type="button" aria-pressed={on} disabled={(Boolean(item.elsewhere) && !item.current) || (ownCopy && Boolean(item.remote))} onClick={() => onBranch(item.current ? null : { name: item.name, create: false })} className={ROW}>
                    <GitBranch size={20} aria-hidden className={`shrink-0 ${on ? 'text-accent' : 'text-ink-400'}`} />
                    <span className="min-w-0 flex-1"><span className="block truncate text-base leading-6 text-ink-100">{item.name}</span>{(item.current || item.elsewhere || item.remote) && <span className="block truncate text-[13px] leading-5 text-ink-400">{item.current ? 'Open on your Mac' : item.elsewhere ? 'Open in another folder' : `On ${item.remote}`}</span>}</span>
                    {on && <Check size={20} aria-hidden className="shrink-0 text-accent" />}
                  </button></li>
                );
              })}
            </ul>
        </div>
      </div>
    </Dialog>
  );
}
