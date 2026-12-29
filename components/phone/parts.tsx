'use client';

import { useEffect, useState } from 'react';
import { htmlSanitizeSchema } from '@/lib/markdown/html';
import ReactMarkdown from 'react-markdown';
import { remarkAsTyped, remarkHtmlAsText, remarkLiteralIntraword } from '@/components/composer/asTyped';
import { MERMAID_SETTLE_MS, MermaidDiagram, mermaidSource } from '@/components/markdown/Mermaid';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import type { RunView } from '@/lib/remote/types';
import { Loader2, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { Line } from './connection';
import { webAddress } from '@/lib/security/webAddress';
import { lineNumbers, type LineRef } from './brief';

/** A number that changes, so "3 min ago" stays true. */
export function useNow(every = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

export const ago = (at: number, now: number): string => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
};
/** How far off a time is, in the words a person would use. */
export const until = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 60) return minutes < 2 ? 'any moment now' : `in ${minutes} min`;
  const time = new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  return new Date(at).toDateString() === new Date(now).toDateString() ? `today at ${time}` : `${new Date(at).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} at ${time}`;
};
export const lasted = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? `${Math.max(1, Math.round(ms / 1000))} s` : minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

/** Tokens in short form: 1.2k, 3.4M. */
export const tokens = (count: number): string => (count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1_000 ? `${(count / 1_000).toFixed(1)}k` : String(count));
/** A cost estimate. Shown as "about", because it comes from the provider's list rates. */
export const money = (usd: number | undefined): string => (usd === undefined ? 'cost not known' : usd < 0.01 ? (usd > 0 ? 'under 1 cent' : '$0.00') : `$${usd.toFixed(2)}`);

export const STATE: Record<RunView['state'], { word: string; dot: string; text: string }> = {
  working: { word: 'Working', dot: 'bg-accent', text: 'text-accent' },
  waiting: { word: 'Needs you', dot: 'bg-warn', text: 'text-warn' },
  queued: { word: 'Queued', dot: 'bg-ink-500', text: 'text-ink-300' },
  blocked: { word: 'Model not answering', dot: 'bg-warn', text: 'text-warn' },
  done: { word: 'Finished', dot: 'bg-accent-cool', text: 'text-accent-cool' },
  failed: { word: 'Failed', dot: 'bg-danger', text: 'text-danger' },
  stopped: { word: 'Stopped', dot: 'bg-ink-500', text: 'text-ink-300' },
  interrupted: { word: 'Cut off', dot: 'bg-warn', text: 'text-warn' },
  asleep: { word: 'Asleep', dot: 'bg-ink-500', text: 'text-ink-300' },
};

export function StateWord({ state, needsLook }: { state: RunView['state']; needsLook?: boolean }) {
  const { word, dot, text } = state === 'done' && needsLook ? { word: 'Check the result', dot: 'bg-warn', text: 'text-warn' } : STATE[state];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium ${text}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${dot} ${state === 'working' ? 'motion-safe:animate-pulse' : ''}`} />
      {word}
    </span>
  );
}

/** The agent's words. Links open in a new tab, and pictures are not loaded: an address in them could say who is reading. */
export function Words({ text, showAddress = false, asTyped = false }: { text: string; /** Name the site beside each link, where the words may not be the agent's own. */ showAddress?: boolean; /** A person's own words: anything like HTML is shown as typed. */ asTyped?: boolean }) {
  return (
    <div className="phone-words min-w-0 break-words text-base leading-6 text-ink-200">
      <ReactMarkdown
        remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkLiteralIntraword, asTyped ? remarkAsTyped : remarkHtmlAsText]}
        rehypePlugins={[[rehypeSanitize, htmlSanitizeSchema]]}
        components={{
          a: ({ href, children }) => (webAddress(href) ? <><a href={webAddress(href) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">{children}</a>{showAddress && <span className="text-ink-400"> ({new URL(webAddress(href)!).host})</span>}</> : <span>{children}</span>),
          img: ({ alt }) => <span className="text-ink-400">[picture{alt ? `: ${alt}` : ''}]</span>,
          table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
          pre: ({ children }) => {
            const source = mermaidSource(children);
            return source === null ? <pre className="whitespace-pre-wrap break-words">{children}</pre> : <MermaidDiagram source={source} settleMs={MERMAID_SETTLE_MS} />;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Words for a speech voice: no code, links or markup, so the voice reads the sentences only. */
export function plainSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reads an answer aloud with the browser's own speech voice. Hidden where the browser has none. */
export function ReadAloud({ text }: { text: string }) {
  const [available, setAvailable] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => setAvailable('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window), []);
  // Stops when the answer leaves the screen, so a voice does not carry on over another run.
  useEffect(() => () => { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); }, []);
  if (!available) return null;
  const toggle = () => {
    const voice = window.speechSynthesis;
    voice.cancel();
    if (speaking) return setSpeaking(false);
    const words = new SpeechSynthesisUtterance(plainSpeech(text));
    words.onend = () => setSpeaking(false);
    words.onerror = () => setSpeaking(false);
    voice.speak(words);
    setSpeaking(true);
  };
  return <IconButton icon={speaking ? VolumeX : Volume2} label={speaking ? 'Stop reading' : 'Read aloud'} tip={speaking ? 'Stop reading' : 'Read aloud'} pressed={speaking} className="!h-11 !w-11" onClick={toggle} />;
}

/** Lines of a change. The sign says what the colour does. Long lines wrap: sideways scrolling hides code on a phone. */
export function Diff({ text, onLine }: { text: string; onLine?: (at: LineRef) => void }) {
  const places = onLine ? lineNumbers(text) : [];
  const lines = text.split('\n').map((line, index) => ({ line, at: places[index] ?? null })).filter(({ line }) => !/^(---|\+\+\+|diff |index )/.test(line));
  return (
    <pre className="overflow-hidden whitespace-pre-wrap break-words py-1 font-mono [font-variant-ligatures:none] text-[13px] leading-5 text-ink-300 [overflow-wrap:anywhere]">
      {lines.map(({ line, at }, index) => {
        const look = line.startsWith('+') ? 'bg-[var(--rl-added)] text-ink-100' : line.startsWith('-') ? 'bg-[var(--rl-removed)] text-ink-100' : line.startsWith('@@') ? 'mt-2 text-ink-500' : '';
        const shape = `block w-full pl-5 pr-3 text-left -indent-2 ${look}`;
        // A tap on the line itself. Out of the tab order: with a keyboard, the file's Comment button is one stop, not hundreds.
        return at && onLine ? <button key={index} type="button" tabIndex={-1} aria-label={`Comment on line ${at.line}`} onClick={() => onLine(at)} className={`${shape} whitespace-pre-wrap [overflow-wrap:anywhere] active:brightness-125`}>{line || ' '}</button> : <span key={index} className={shape}>{line || ' '}</span>;
      })}
    </pre>
  );
}

export function Counts({ added = 0, removed = 0 }: { added?: number; removed?: number }) {
  return (
    <span className="shrink-0 font-mono text-[13px] tabular-nums">
      <span className="text-accent-cool">+{added}</span> <span className="text-danger">-{removed}</span>
    </span>
  );
}

/** The line to the Mac, in words: live, connecting, or offline with the time it was last heard. Tapping an offline line tries again. */
export function LineState({ line, heardAt, onRetry }: { line: Line; heardAt: number | null; onRetry: () => void }) {
  const now = useNow();
  if (line === 'live') return <span className="flex items-center gap-1.5 text-[13px] text-accent-cool"><span aria-hidden className="h-2 w-2 rounded-full bg-accent-cool" />Live</span>;
  if (line === 'connecting') return <span role="status" className="flex items-center gap-1.5 text-[13px] text-ink-400"><Loader2 size={14} aria-hidden className="animate-spin" />Connecting</span>;
  return <button type="button" onClick={onRetry} className="flex min-h-11 items-center gap-1.5 text-right text-[13px] leading-4 text-warn"><RefreshCw size={14} aria-hidden />{heardAt ? `Offline, updated ${ago(heardAt, now)}` : 'Your Mac is not answering'}</button>;
}

/** Shown in place of a list or a run that has not arrived. After a while it says so, and offers to try again. */
export function Waiting({ onRetry, what = 'The list' }: { onRetry: () => void; what?: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 15_000);
    return () => clearTimeout(timer);
  }, []);
  if (!late) return <div role="status" aria-label="Loading" className="space-y-3 pt-1">{[0, 1, 2].map((row) => <div key={row} className="h-24 rounded-2xl bg-ink-850 motion-safe:animate-pulse" />)}</div>;
  return (
    <div role="alert" className="space-y-3 pt-2">
      <p className="text-base leading-6 text-ink-300">{what} has not arrived. Your Mac may be asleep or off the line.</p>
      <IconButton icon={RefreshCw} tone="warn" className="!h-11 !w-11" label="Try again" tip="Try again" onClick={onRetry} />
    </div>
  );
}
