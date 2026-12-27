'use client';

import { Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import { send } from './connection';
import { Words } from './parts';

const LIMIT = 1_000;

/** Asks about a run without stopping it. The question and its answer stay out of the run's conversation. */
export function SideQuestion({ runId, live, onClose }: { runId: string; live: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<Array<{ question: string; answer: string | null; problem?: string }>>([]);
  /** A question that failed is asked again in its place, with the same words. */
  const ask = async (question: string, again?: number) => {
    if (busy) return;
    setBusy(true);
    const result = await send('act', { do: 'side', runId, text: question });
    setBusy(false);
    const entry = result.ok ? { question, answer: result.answer ?? null } : { question, answer: null, problem: result.said };
    setAsked((now) => (again === undefined ? [...now, entry] : now.map((item, index) => (index === again ? entry : item))));
  };
  const sendNew = () => {
    const question = text.trim();
    if (!question || busy) return;
    setText('');
    void ask(question);
  };
  return (
    <Dialog title="Side question" description="Asks about this work without stopping it. The agent does not see your question or the answer." onClose={onClose} actions={undefined}>
      <div className="space-y-5">
        {asked.map((item, index) => (
          <div key={index} className="space-y-2">
            <p className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent/15 px-4 py-2.5 text-base leading-6 text-ink-100">{item.question}</p>
            {item.answer ? <Words text={item.answer} /> : (
              <div className="space-y-1">
                <p role="alert" className="text-sm leading-5 text-danger">{item.problem ?? 'No answer came back.'}</p>
                <button type="button" disabled={!live || busy} onClick={() => void ask(item.question, index)} className="min-h-11 text-sm font-medium text-accent disabled:opacity-50">Ask again</button>
              </div>
            )}
          </div>
        ))}
        {busy && <p role="status" className="flex items-center gap-2 text-ink-400"><Loader2 size={18} aria-hidden className="animate-spin" />Looking at the work…</p>}
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); sendNew(); }}>
          <label className="block">
            <span className="sr-only">Your side question</span>
            <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} maxLength={LIMIT} placeholder="Which file holds the login check?" className="block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-2.5 text-base leading-6 text-ink-100 placeholder:text-ink-500" />
          </label>
          <Button type="submit" icon={Send} tone="go" filled className="min-h-12 w-full !text-base" busy={busy} disabled={!live || !text.trim()}>{live ? 'Ask' : 'Waiting for your Mac'}</Button>
        </form>
      </div>
    </Dialog>
  );
}
