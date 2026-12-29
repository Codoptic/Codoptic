'use client';

import { Loader2, RefreshCw, Send, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { parseSideFrames, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { Words } from './parts';

const LIMIT = 1_000;
const HISTORY_TURNS = 4;

/** Asks about a run without stopping it. The question and its answer stay out of the run's conversation. */
export function SideQuestion({ runId, onClose }: { runId: string; live?: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<Array<{ question: string; answer: string | null; problem?: string }>>([]);
  const abort = useRef<AbortController | null>(null);
  const lastAnswer = asked.at(-1)?.answer ?? '';
  const progress = `${asked.length}:${lastAnswer.length}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!busy) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [busy, progress]);
  /** A question that failed is asked again in its place, with the same words. */
  const ask = async (question: string, again?: number) => {
    if (busy) return;
    setBusy(true);
    const history = asked.filter((item) => item.answer).slice(-HISTORY_TURNS).map((item) => ({ question: item.question, answer: item.answer!.slice(0, 2_000) }));
    const entry = { question, answer: '' as string | null, problem: undefined as string | undefined };
    setAsked((now) => (again === undefined ? [...now, entry] : now.map((item, index) => (index === again ? entry : item))));
    const controller = new AbortController();
    abort.current = controller;
    try {
      const response = await fetch(`/api/phone/runs/${encodeURIComponent(runId)}/side`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, history }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `The side question failed (${response.status}).`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let answer = '';
      const apply = (event: SideStreamEvent) => {
        if (event.type === 'delta') {
          answer += event.delta;
          setAsked((now) => now.map((item, index) => (index === (again ?? now.length - 1) ? { ...item, answer } : item)));
        } else if (event.type === 'error') {
          throw new Error(event.message);
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        buffer += done ? `${decoder.decode()}\n\n` : decoder.decode(value, { stream: true });
        const parsed = parseSideFrames(buffer);
        buffer = parsed.rest;
        for (const event of parsed.events) apply(event);
        if (done) break;
      }
      if (!answer.trim()) throw new Error('No answer came back.');
    } catch (error) {
      if (controller.signal.aborted) {
        setAsked((now) => now.map((item, index) => (index === (again ?? now.length - 1) ? { question, answer: null, problem: 'Stopped.' } : item)));
        return;
      }
      const problem = error instanceof Error ? error.message : 'No answer came back.';
      setAsked((now) => now.map((item, index) => (index === (again ?? now.length - 1) ? { question, answer: null, problem } : item)));
    } finally {
      setBusy(false);
    }
  };
  const sendNew = () => {
    const question = text.trim();
    if (!question || busy) return;
    setText('');
    void ask(question);
  };
  return (
    <Dialog title="Side question" description="Asks about this work without stopping it. The agent does not see your question or the answer." onClose={() => { abort.current?.abort(); onClose(); }} actions={undefined}>
      <div className="space-y-5">
        {asked.map((item, index) => (
          <div key={index} className="space-y-2">
            <div className="break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-base leading-6 text-ink-100 [&_p]:whitespace-pre-wrap"><Words text={item.question} asTyped /></div>
            {item.answer ? <Words text={item.answer} /> : item.problem ? (
              <div className="space-y-1">
                <p role="alert" className="text-sm leading-5 text-danger">{item.problem}</p>
                <IconButton icon={RefreshCw} className="!h-11 !w-11" disabled={busy} onClick={() => void ask(item.question, index)} label="Ask again" tip="Ask again" />
              </div>
            ) : (
              <p role="status" className="flex items-center gap-2 text-ink-400"><Loader2 size={18} aria-hidden className="animate-spin" />{takingAWhile ? 'The model is taking a while. You can stop it.' : 'Looking at the work…'}</p>
            )}
          </div>
        ))}
        {busy && asked.at(-1)?.answer ? <p role="status" className="sr-only">{takingAWhile ? 'The model is taking a while.' : 'The answer is still arriving.'}</p> : null}
        {busy && <IconButton icon={Square} tone="stop" className="!h-11 !w-11" label="Stop this side answer" tip="Stop this side answer" onClick={() => abort.current?.abort()} />}
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); sendNew(); }}>
          <label className="block">
            <span className="sr-only">Your side question</span>
            <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} maxLength={LIMIT} placeholder="Which file holds the login check?" className="block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-2.5 text-base leading-6 text-ink-100 placeholder:text-ink-500" />
          </label>
          <Button type="submit" icon={Send} tone="go" filled className="min-h-12 w-full !text-base" busy={busy} disabled={!text.trim()}>Ask</Button>
        </form>
      </div>
    </Dialog>
  );
}
