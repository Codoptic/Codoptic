'use client';

import { ArrowDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDashed, FileDiff, Loader2, Send, Square, Wrench } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult, ChangedFile, FeedItem, NeedView, RunView } from '@/lib/remote/types';
import { send, type RunFeedState } from './connection';
import { Counts, Diff, lasted, StateWord, useNow, Words } from './parts';

const NEAR = 96;

export function RunScreen({ run, feed, needs, live, onBack, onNeed, onSaid }: { run: RunView | null; feed: RunFeedState; needs: NeedView[]; live: boolean; onBack: () => void; onNeed: (need: NeedView) => void; onSaid: (result: ActResult) => void }) {
  const now = useNow(1_000);
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [behind, setBehind] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [changes, setChanges] = useState(false);
  const [text, setText] = useState('');
  const writing = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New lines are followed only while the reader is at the end. Someone reading further up is never moved.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (following.current) el.scrollTop = el.scrollHeight;
    else setBehind(true);
  }, [feed.items]);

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
  const say = async () => {
    if (await act({ do: 'say', runId: feed.runId, text: text.trim() })) {
      setText('');
      toEnd();
    }
  };

  const files = feed.items.some((item) => item.kind === 'file') || Boolean(run?.filesChanged);
  const done = feed.plan.filter((step) => step.done).length;
  return (
    <div className="flex h-dvh flex-col bg-ink-950 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <header className="shrink-0 border-b border-ink-700 pb-2 pl-1 pr-2 pt-[max(6px,env(safe-area-inset-top))]">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Back" onClick={onBack} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-300 active:bg-ink-800"><ChevronLeft size={24} aria-hidden /></button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold leading-5 text-ink-100">{run?.title ?? 'Run'}</h1>
            <p className="flex items-center gap-2 text-[13px] leading-5 text-ink-400">
              {run && <StateWord state={run.state} />}
              <span className="truncate">{run ? `${run.project}, ${lasted((run.endedAt ?? now) - run.startedAt)}` : ''}</span>
            </p>
          </div>
          {files && <IconButton icon={FileDiff} label="Changed files" tone="change" className="!h-11 !w-11" onClick={() => setChanges(true)} />}
          {run?.live && <IconButton icon={Square} label="Stop the run" tone="stop" className="!h-11 !w-11" disabled={!live} onClick={() => setStopping(true)} />}
        </div>
      </header>

      <div ref={box} onScroll={(event) => { const el = event.currentTarget; following.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR; if (following.current && behind) setBehind(false); }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
        {feed.plan.length > 0 && (
          <details className="mb-4 rounded-xl bg-ink-850 px-4 py-2.5" open={feed.plan.length <= 4 && done < feed.plan.length}>
            <summary className="flex min-h-7 cursor-pointer items-center justify-between text-sm font-medium text-ink-100">Plan<span className="tabular-nums text-ink-400">{done} of {feed.plan.length} done</span></summary>
            <ol className="space-y-1.5 py-2">
              {feed.plan.map((step) => (
                <li key={step.id} className={`flex gap-2 text-sm leading-5 ${step.done ? 'text-ink-400' : 'text-ink-200'}`}>
                  {step.done ? <CircleCheck size={16} aria-label="Done" className="mt-0.5 shrink-0 text-accent-cool" /> : <CircleDashed size={16} aria-label="To do" className="mt-0.5 shrink-0 text-ink-500" />}
                  {step.text}
                </li>
              ))}
            </ol>
          </details>
        )}
        {!feed.loaded && <p role="status" className="flex items-center gap-2 text-ink-400"><Loader2 size={18} aria-hidden className="animate-spin" />Loading the run…</p>}
        {feed.missing && <p className="text-ink-300">This run is no longer in the list.</p>}
        <ol className="space-y-4" aria-label="What happened">
          {feed.items.map((item) => <Item key={item.id} item={item} />)}
        </ol>
        {run?.state === 'working' && feed.loaded && <p role="status" className="mt-4 flex items-center gap-2 text-sm text-ink-400"><span aria-hidden className="h-2 w-2 rounded-full bg-accent motion-safe:animate-pulse" />Working{run.model ? ` with ${run.model.split('/').pop()}` : ''}</p>}
        {run?.state === 'blocked' && <p role="status" className="mt-4 text-sm leading-5 text-warn">{run.note ?? 'The model is not answering. Codoptic keeps trying.'}</p>}
      </div>

      {behind && (
        <div className="pointer-events-none relative h-0">
          <button type="button" onClick={toEnd} className="pointer-events-auto absolute bottom-3 left-1/2 inline-flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full bg-accent px-4 text-sm font-medium text-on-accent shadow-lg"><ArrowDown size={16} aria-hidden />Latest</button>
        </div>
      )}

      <footer className="shrink-0 space-y-2 border-t border-ink-700 bg-ink-900 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2.5">
        {needs.map((need) => (
          <button key={need.id} type="button" onClick={() => onNeed(need)} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-warn/60 bg-warn/10 px-4 py-2 text-left active:bg-warn/20">
            <CircleAlert size={20} aria-hidden className="shrink-0 text-warn" />
            <span className="min-w-0 flex-1"><span className="block font-semibold text-ink-100">{need.message.headline}</span><span className="block truncate text-sm text-ink-300">{need.message.detail?.split('\n')[0] ?? need.message.body?.split('\n')[0]}</span></span>
            <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-400" />
          </button>
        ))}
        {error && <p role="alert" className="px-1 text-sm text-danger">{error}</p>}
        {run && (run.canSay ? (
          <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim() && !busy && live) void say(); }}>
            <label className="min-w-0 flex-1">
              <span className="sr-only">Message to the agent</span>
              <textarea ref={writing} value={text} onChange={(event) => setText(event.target.value)} rows={1} maxLength={8_000} placeholder={!live ? 'Reconnect to write' : run.live ? 'Tell the agent something' : 'Say what to do next'} disabled={!live} className="block min-h-11 w-full resize-none rounded-[22px] border border-ink-600 bg-ink-950 px-4 py-2.5 text-base leading-6 text-ink-100 placeholder:text-ink-500 disabled:opacity-60" />
            </label>
            <button type="submit" aria-label="Send" disabled={!live || busy || !text.trim()} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent disabled:opacity-40">{busy ? <Loader2 size={18} aria-hidden className="animate-spin" /> : <Send size={18} aria-hidden />}</button>
          </form>
        ) : <p className="px-1 text-sm text-ink-400">This conversation has moved on in a later run.</p>)}
      </footer>

      {stopping && (
        <Dialog title="Stop this run?" onClose={() => setStopping(false)} actions={<div className="flex w-full gap-3"><Button className="flex-1" onClick={() => setStopping(false)}>Keep going</Button><Button icon={Square} tone="stop" filled className="flex-1" busy={busy} disabled={!live} onClick={() => void act({ do: 'stop', runId: feed.runId }).then(() => setStopping(false))}>Stop the run</Button></div>}>
          <p className="text-base leading-6">Files it has already written stay as they are. You can carry on in the same conversation later.</p>
        </Dialog>
      )}
      {changes && <ChangesSheet runId={feed.runId} onClose={() => setChanges(false)} />}
    </div>
  );
}

function Item({ item }: { item: FeedItem }) {
  switch (item.kind) {
    case 'you': return <li className="ml-8 whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-base leading-6 text-ink-100"><span className="sr-only">You: </span>{item.text.length > 700 ? <Long text={item.text} /> : item.text}</li>;
    case 'agent': return <li><Words text={item.text} /></li>;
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
      return <li className={`text-sm leading-5 ${tone} ${item.kind === 'end' ? 'border-t border-ink-700 pt-3 font-medium' : ''}`}>{item.text}{item.detail && <span className="mt-1 block font-normal text-ink-300">{item.detail}</span>}</li>;
    }
  }
}

function Long({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return <>{open ? text : `${text.slice(0, 500).trimEnd()}…`}<button type="button" onClick={() => setOpen(!open)} className="mt-1 block min-h-11 text-sm font-medium text-accent">{open ? 'Show less' : 'Show all'}</button></>;
}

export function ChangesSheet({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [view, setView] = useState<{ files: ChangedFile[]; more: number } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let gone = false;
    fetch(`/api/phone/runs/${encodeURIComponent(runId)}/changes`).then((answer) => (answer.ok ? answer.json() : Promise.reject(new Error()))).then((value) => !gone && setView(value), () => !gone && setError(true));
    return () => { gone = true; };
  }, [runId]);
  const total = view?.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
  return (
    <Dialog title="Changed files" description={view && total ? <span className="flex gap-2">{view.files.length} {view.files.length === 1 ? 'file' : 'files'} <Counts {...total} /></span> : undefined} onClose={onClose} width={900}>
      {error && <p role="alert" className="text-danger">The changes could not be loaded. Close this and try again.</p>}
      {!view && !error && <p role="status" className="flex items-center gap-2 text-ink-400"><Loader2 size={18} aria-hidden className="animate-spin" />Loading…</p>}
      {view && !view.files.length && <p className="text-base text-ink-300">This run has not changed any files.</p>}
      <ul className="-mx-5 divide-y divide-ink-700">
        {view?.files.map((file) => (
          <li key={file.path}><details open={view.files.length === 1}>
            <summary className="sticky top-0 flex min-h-12 cursor-pointer items-center gap-3 bg-ink-900 px-5"><span className="min-w-0 flex-1 truncate text-left font-mono text-[13px] text-ink-100" dir="rtl"><bdi>{file.path}</bdi></span>{file.deleted && <span className="text-[13px] text-danger">deleted</span>}<Counts added={file.added} removed={file.removed} /></summary>
            <Diff text={file.diff} />
            {file.cut && <p className="px-5 pb-3 text-sm text-ink-400">The rest is too long for a phone. Read it on your Mac.</p>}
          </details></li>
        ))}
      </ul>
      {view && view.more > 0 && <p className="pt-3 text-sm text-ink-400">And {view.more} more files.</p>}
    </Dialog>
  );
}
