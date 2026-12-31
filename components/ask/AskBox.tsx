'use client';

import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { buildSend, initialState, orderFolders, readDraft, readRecentFolders, reduce, rememberDraft, rememberFolder, sentLink, sessionForSend, type AskFolder, type AskState, writeRecentFolders } from '@/lib/ask-key/askState';

/** The ask box page: one text box, Tic or Code, Return sends. Loaded in the small floating box and in a browser tab. */
interface Project { id: string; name: string; rootPath: string }

export function AskBox() {
  const [state, dispatch] = useReducer(reduce, undefined, initialState);
  const [tic] = useTicId();
  const [projects] = useProjects();
  // The folder list is filled in after the page loads, so the first render never shows a folder order that differs.
  const [recent, setRecent] = useState<string[]>(() => (typeof window === 'undefined' ? [] : readRecentFolders(window.localStorage)));
  const ordered = useMemo(() => orderFolders(projects, recent), [projects, recent]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { field.current?.focus(); }, []);
  // What was typed comes back when the box is shown again, or the page reloads; so does the folder order.
  useEffect(() => {
    const saved = readDraft(window.localStorage);
    if (saved) dispatch({ type: 'edit', text: saved });
  }, []);
  useEffect(() => {
    const first = ordered[0];
    if (state.mode !== 'code' || state.folder || !first) return;
    dispatch({ type: 'folder', folder: toFolder(first) });
  }, [state.mode, state.folder, ordered]);
  // The folder used last is listed first, and it is remembered when it is chosen or a task starts in it.
  const pick = (id: string) => {
    dispatch({ type: 'folder', folder: ordered.map(toFolder).find((item) => item.id === id) ?? null });
    const next = rememberFolder(recent, id);
    setRecent(next);
    writeRecentFolders(window.localStorage, next);
  };

  const submit = async () => {
    if (state.phase === 'sending' || state.draft.trim() === '') return;
    if (state.mode === 'code' && !state.folder) return void dispatch({ type: 'send' });
    dispatch({ type: 'send' });
    if (state.folder) pick(state.folder.id);
    // One conversation per task: a fresh id, unless the person chose Follow up for this send.
    const sessionId = sessionForSend(state, crypto.randomUUID());
    let request;
    try {
      request = buildSend({ mode: state.mode, text: state.draft, tic, folder: state.folder, sessionId });
    } catch (error) {
      return void dispatch({ type: 'failed', reason: 'refused', message: error instanceof Error ? error.message : undefined });
    }
    const response = await fetch(request.url, { method: request.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request.body) }).catch(() => null);
    if (!response) return void dispatch({ type: 'failed', reason: 'offline' });
    if (!response.ok) {
      const answer = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null;
      const message = typeof answer?.error === 'string' ? answer.error : answer?.error?.message;
      return void dispatch({ type: 'failed', reason: 'refused', message });
    }
    // Tic answers at once. A Code run is started on the server and goes on by itself, so the page does not hold the answer.
    rememberDraft(window.localStorage, '');
    dispatch({ type: 'sent', link: sentLink({ mode: state.mode, sessionId, tic }), ...(state.mode === 'code' ? { conversation: sessionId } : {}) });
  };

  return (
    <main className="flex h-dvh flex-col gap-3 bg-ink-900 p-4 text-ink-100">
      <div className="flex items-center gap-2">
        <div role="group" aria-label="Send to" className="inline-flex rounded-md border border-ink-700 p-0.5 text-sm">
          {(['tic', 'code'] as const).map((mode) => (
            <button key={mode} type="button" aria-pressed={state.mode === mode} onClick={() => dispatch({ type: 'mode', mode })} className={`ui-target rounded px-3 py-1 ${state.mode === mode ? 'bg-ink-700 text-ink-100' : 'text-ink-300'}`}>
              {mode === 'tic' ? 'Tic' : 'Code'}
            </button>
          ))}
        </div>
        {state.mode === 'code' && projects.length > 0 && (
          <select aria-label="Folder" value={state.folder?.id ?? ''} onChange={(event) => pick(event.target.value)} className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm">
            {ordered.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        )}
        {state.mode === 'code' && projects.length === 0 && <span className="text-[13px] text-ink-400">No folders yet. Add one in Code Space.</span>}
      </div>
      <textarea
        ref={field}
        aria-label="Message"
        value={state.draft}
        onChange={(event) => {
          rememberDraft(window.localStorage, event.target.value);
          dispatch({ type: 'edit', text: event.target.value });
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={state.mode === 'tic' ? 'Ask Tic, or tell it what to do' : 'Describe the change for Code'}
        className="min-h-0 flex-1 resize-none rounded-md border border-ink-700 bg-ink-800 p-3 text-[15px] leading-6 outline-none focus:border-accent"
      />
      {state.mode === 'code' && state.conversation && (
        <button type="button" aria-pressed={state.followUp} onClick={() => dispatch({ type: 'follow', on: !state.followUp })} className="ui-target self-start rounded-md border border-ink-700 px-3 py-1 text-[13px] text-ink-200" title="Send the next message into the conversation you just used">
          {state.followUp ? 'Following up: next message joins that conversation' : 'Follow up in the same conversation'}
        </button>
      )}
      <Status state={state} />
    </main>
  );
}

function Status({ state }: { state: AskState }) {
  if (state.phase === 'sent' && state.sent) {
    return (
      <p role="status" className="text-[13px] text-accent-cool">
        Sent. <a href={state.sent.link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Open the full conversation</a>
      </p>
    );
  }
  if (state.phase === 'sending') return <p role="status" className="text-[13px] text-ink-400">Sending…</p>;
  if (state.error) return <p role="alert" className="text-[13px] leading-5 text-danger">{state.error}</p>;
  return <p className="text-[13px] text-ink-400">Return sends. Shift+Return starts a new line. Esc hides this box.</p>;
}

const toFolder = (project: Project): AskFolder => ({ id: project.id, name: project.name, root: project.rootPath });

function useTicId() {
  const [tic, set] = useState('');
  useEffect(() => {
    let alive = true;
    fetch('/api/tic').then((response) => (response.ok ? response.json() : null)).then((view: { tic?: { id: string } } | null) => {
      if (alive && view?.tic?.id) set(view.tic.id);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return [tic, set] as const;
}

function useProjects() {
  const [projects, set] = useState<Project[]>([]);
  useEffect(() => {
    let alive = true;
    fetch('/api/code-space/projects').then((response) => (response.ok ? response.json() : { projects: [] })).then((data: { projects?: Project[] }) => {
      if (alive) set(data.projects ?? []);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  return [projects, set] as const;
}
