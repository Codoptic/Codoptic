'use client';

import { Plus, SlidersHorizontal, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Button, Dialog, ErrorLine, IconButton, Switch } from '@/components/ui';
import type { PaneProps } from './ProjectScreen';
import { closeTerminal, forgetTyping, listTerminals, openTerminal, type TerminalInfo } from './terminalClient';

/** The xterm view loads only when a terminal is opened, so the rest of the phone page stays light. */
const TerminalView = lazy(() => import('./TerminalView').then((module) => ({ default: module.TerminalView })));

const SIZE_KEY = 'codoptic:phone-terminal-font';
const READER_KEY = 'codoptic:phone-terminal-reader';
const MIN_FONT = 13;
const MAX_FONT = 22;
const DEFAULT_FONT = 14;

function readStored<T>(key: string, fallback: T, parse: (raw: string) => T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : parse(raw);
  } catch {
    return fallback;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing may refuse storage; the choice then lasts for this visit only.
  }
}

/** Several terminals in one project, each a shell in its folder. Leaving the pane keeps the shells; coming back reattaches. */
export function TerminalPane({ project, live }: PaneProps) {
  const [terms, setTerms] = useState<TerminalInfo[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [exited, setExited] = useState<Record<string, number | null>>({});
  // Which terminal the line state is about: a change of terminal starts it afresh.
  const [line, setLine] = useState<{ id: string | null; stream: boolean; typing: boolean }>({ id: null, stream: false, typing: false });
  const [busy, setBusy] = useState<'opening' | 'closing' | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [options, setOptions] = useState(false);
  const [fontSize, setFontSize] = useState(DEFAULT_FONT);
  const [reader, setReader] = useState(false);

  useEffect(() => {
    setFontSize(readStored(SIZE_KEY, DEFAULT_FONT, (raw) => Math.min(MAX_FONT, Math.max(MIN_FONT, Number(raw) || DEFAULT_FONT))));
    setReader(readStored(READER_KEY, false, (raw) => raw === '1'));
  }, []);

  const load = useCallback(async () => {
    try {
      const list = await listTerminals(project.id);
      setListError(null);
      setTerms(list);
      setSelected((now) => (now && list.some((item) => item.id === now) ? now : list[0]?.id ?? null));
    } catch (error) {
      setListError(error instanceof Error ? error.message : 'The terminals could not be read.');
      setTerms((now) => now ?? []);
    }
  }, [project.id]);

  // Reads the list again when the line comes back, so a terminal opened or closed elsewhere is not missed.
  useEffect(() => {
    if (live) void load();
  }, [live, load]);

  const select = (id: string) => setSelected(id);

  const add = async () => {
    setBusy('opening');
    setSaid(null);
    const result = await openTerminal(project.id);
    setBusy(null);
    if (!result.ok) return setSaid(result.said);
    setTerms((now) => [...(now ?? []), result.terminal]);
    setSelected(result.terminal.id);
    setSaid('Opened a terminal.');
  };

  const remove = async (id: string): Promise<boolean> => {
    setBusy('closing');
    const result = await closeTerminal(id);
    setBusy(null);
    if (!result.ok) {
      setSaid(result.said);
      return false;
    }
    forgetTyping(id);
    drop(id);
    return true;
  };

  /** Takes a terminal out of the list; the one next to it is chosen when the one shown was the one removed. */
  const drop = (id: string) => {
    const rest = (terms ?? []).filter((item) => item.id !== id);
    setTerms(rest);
    setSelected((current) => (current === id ? rest.at(-1)?.id ?? null : current));
    setExited((now) => {
      const { [id]: _gone, ...others } = now;
      return others;
    });
  };

  const restart = async (id: string) => {
    setSaid(null);
    if (!(await remove(id))) return;
    await add();
  };

  const gone = (id: string) => {
    forgetTyping(id);
    drop(id);
    setSaid('That terminal is no longer on your Mac.');
  };

  const current = terms?.find((item) => item.id === selected) ?? null;
  const index = terms?.findIndex((item) => item.id === selected) ?? -1;
  const code = current ? exited[current.id] : undefined;
  const ended = current !== null && current.id in exited;
  const waiting = current !== null && line.id === current.id && (line.stream || line.typing);

  const size = (next: number) => {
    const clamped = Math.min(MAX_FONT, Math.max(MIN_FONT, next));
    setFontSize(clamped);
    store(SIZE_KEY, String(clamped));
  };

  return (
    <section aria-label="Terminal" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-ink-700 px-2 py-1">
        <div role="tablist" aria-label="Open terminals" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {(terms ?? []).map((item, n) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === selected}
              onClick={() => select(item.id)}
              className={`min-h-11 shrink-0 rounded-lg px-3 text-[15px] ${item.id === selected ? 'bg-accent/15 font-semibold text-accent' : 'text-ink-300 active:bg-ink-800'}`}
            >
              Terminal {n + 1}
            </button>
          ))}
        </div>
        <IconButton icon={Plus} label="New terminal" tip="Open another shell in this project" side="bottom" onClick={add} busy={busy === 'opening'} disabled={terms === null || busy !== null} className="!h-11 !w-11" />
        <button type="button" aria-label="Smaller text" disabled={fontSize <= MIN_FONT} onClick={() => size(fontSize - 1)} className="min-h-11 min-w-11 rounded-lg text-[15px] text-ink-300 active:bg-ink-800 disabled:opacity-40">
          A−
        </button>
        <button type="button" aria-label="Larger text" disabled={fontSize >= MAX_FONT} onClick={() => size(fontSize + 1)} className="min-h-11 min-w-11 rounded-lg text-[17px] text-ink-300 active:bg-ink-800 disabled:opacity-40">
          A+
        </button>
        <IconButton icon={SlidersHorizontal} label="Terminal options" tip="Screen reader and other options" side="bottom" onClick={() => setOptions(true)} className="!h-11 !w-11" />
        <IconButton icon={X} label="Close this terminal" tip="Stop this shell" side="bottom" tone="stop" onClick={() => setConfirmClose(true)} disabled={!current || busy !== null} className="!h-11 !w-11" />
      </div>

      {current && <p className="truncate px-3 pt-1 font-mono text-[13px] text-ink-400">{index >= 0 ? `Terminal ${index + 1}` : ''}{current.lastLine ? ` · ${current.lastLine}` : ''}</p>}
      {!live && <p role="status" className="px-3 pt-1 text-[13px] text-warn">Waiting for your Mac. Your terminals keep running.</p>}
      {waiting && live && <p role="status" className="px-3 pt-1 text-[13px] text-warn">Waiting for the line. What you type is kept and sent when it is back.</p>}
      <ErrorLine message={listError} onRetry={load} className="px-3 pt-2" />
      {said && <p role="status" aria-live="polite" className="px-3 pt-1 text-[13px] text-ink-300">{said}</p>}

      {terms === null && !listError && <p className="p-5 text-base text-ink-300">Loading terminals…</p>}

      {terms !== null && terms.length === 0 && !listError && (
        <div className="flex flex-1 flex-col items-start gap-3 p-5">
          <p className="text-base text-ink-300">No terminal is open in {project.name}.</p>
          <Button tone="go" filled onClick={add} disabled={busy !== null}>Open a terminal</Button>
        </div>
      )}

      {current && !ended && (
        <Suspense fallback={<p className="p-5 text-base text-ink-300">Opening the terminal…</p>}>
          <TerminalView
            key={`${current.id}-${reader ? 'reader' : 'screen'}`}
            terminal={current}
            fontSize={fontSize}
            screenReader={reader}
            onGone={() => gone(current.id)}
            onExit={(next) => setExited((now) => ({ ...now, [current.id]: next }))}
            onLine={(source, down) =>
              setLine((now) => {
                const base = now.id === current.id ? now : { id: current.id, stream: false, typing: false };
                return { ...base, [source]: down };
              })
            }
            onSaid={setSaid}
          />
        </Suspense>
      )}

      {current && ended && (
        <div className="flex flex-1 flex-col items-start gap-3 p-5">
          <p role="status" className="text-base text-ink-200">{code === null || code === undefined ? 'The shell ended.' : `The shell ended with code ${code}.`}</p>
          <Button tone="go" filled onClick={() => restart(current.id)} disabled={busy !== null}>Start again</Button>
        </div>
      )}

      {confirmClose && current && (
        <Dialog
          title="Close this terminal?"
          description="The shell stops, and anything running in it stops too."
          onClose={() => setConfirmClose(false)}
          actions={
            <>
              <Button tone="plain" onClick={() => setConfirmClose(false)}>Keep it</Button>
              <Button tone="stop" filled onClick={() => { setConfirmClose(false); void remove(current.id); }}>Close it</Button>
            </>
          }
        />
      )}

      {options && (
        <Dialog title="Terminal options" onClose={() => setOptions(false)} actions={<Button tone="go" onClick={() => setOptions(false)}>Done</Button>}>
          <Switch
            label="Screen reader mode"
            hint="Turn on if you use a screen reader. The terminal reads its output aloud."
            checked={reader}
            onChange={(next) => {
              setReader(next);
              store(READER_KEY, next ? '1' : '0');
            }}
          />
        </Dialog>
      )}
    </section>
  );
}
