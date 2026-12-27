'use client';

import '@xterm/xterm/css/xterm.css';
import type { Terminal as XTerm } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import { typingFor, type TerminalInfo, type TypingQueue } from './terminalClient';
import { TerminalKeys } from './TerminalKeys';

/** What the terminal sends for a key that the phone keyboard cannot type: Ctrl with a letter, space or a symbol. */
export function controlOf(data: string): string {
  if (data.length !== 1) return data;
  if (data === ' ') return '\u0000';
  const code = data.toUpperCase().charCodeAt(0);
  return code >= 64 && code <= 95 ? String.fromCharCode(code & 31) : data;
}

const PALETTE = {
  dark: { background: '#11131c', foreground: '#eceef6', cursor: '#7d95ff', selectionBackground: 'rgba(125, 149, 255, 0.35)' },
  light: { background: '#ffffff', foreground: '#12141c', cursor: '#1f3fe0', selectionBackground: 'rgba(31, 63, 224, 0.2)' },
};
const isDark = () => document.documentElement.dataset.theme !== 'light';
const SIZE_DEBOUNCE_MS = 150;
const RECHECK_MS = 2_000;

export interface TerminalViewProps {
  terminal: TerminalInfo;
  fontSize: number;
  /** Read by the screen reader from the start. Changing it remounts the view, which shows the kept output again. */
  screenReader: boolean;
  onGone: () => void;
  onExit: (code: number | null) => void;
  onLine: (source: 'stream' | 'typing', waiting: boolean) => void;
  onSaid: (text: string) => void;
}

/** One terminal: an xterm in the space given, its output from the Mac, and the keys the phone needs. */
export function TerminalView(props: TerminalViewProps) {
  const { terminal, fontSize, screenReader, onSaid } = props;
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const [ctrl, setCtrl] = useState(false);
  const ctrlRef = useRef(false);
  const [selected, setSelected] = useState<string | null>(null);
  const live = useRef<{ term?: XTerm; queue?: TypingQueue; refit?: () => void }>({});

  const typed = (data: string) => {
    let out = data;
    if (ctrlRef.current && data.length === 1) {
      out = controlOf(data);
      ctrlRef.current = false;
      setCtrl(false);
    }
    live.current.queue?.type(out);
  };
  const focus = () => live.current.term?.focus();

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const id = terminal.id;
    let disposed = false;
    let ended = false;
    let term: XTerm | undefined;
    let fit: FitAddon | undefined;
    let source: EventSource | null = null;
    let lastId = '';
    let sizeTimer: ReturnType<typeof setTimeout> | undefined;
    let recheckTimer: ReturnType<typeof setTimeout> | undefined;
    let sent = '';
    const queue = typingFor(id, terminal.inputSeq, {
      onWaiting: (waiting) => latest.current.onLine('typing', waiting),
      onGone: () => latest.current.onGone(),
    });
    live.current.queue = queue;

    const sendSize = () => {
      if (!term) return;
      const key = `${term.cols}x${term.rows}`;
      if (key === sent) return;
      sent = key;
      void fetch(`/api/phone/terminal/${id}/resize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cols: term.cols, rows: term.rows }) }).catch(() => {
        sent = '';
      });
    };
    const refit = () => {
      if (!term || !fit) return;
      fit.fit();
      clearTimeout(sizeTimer);
      sizeTimer = setTimeout(sendSize, SIZE_DEBOUNCE_MS);
    };
    live.current.refit = refit;

    const connect = () => {
      if (disposed || ended || !term) return;
      source?.close();
      const after = lastId ? `?after=${encodeURIComponent(lastId)}` : '';
      const next = new EventSource(`/api/phone/terminal/${id}/stream${after}`);
      source = next;
      next.onopen = () => latest.current.onLine('stream', false);
      next.addEventListener('output', (event) => {
        const message = event as MessageEvent<string>;
        lastId = message.lastEventId;
        term?.write((JSON.parse(message.data) as { text: string }).text);
      });
      next.addEventListener('reset', (event) => {
        lastId = (event as MessageEvent<string>).lastEventId;
        term?.reset();
      });
      next.addEventListener('exit', (event) => {
        const code = (JSON.parse((event as MessageEvent<string>).data) as { code: number | null }).code;
        ended = true;
        next.close();
        source = null;
        latest.current.onExit(typeof code === 'number' ? code : null);
      });
      next.onerror = () => {
        if (source !== next) return;
        latest.current.onLine('stream', true);
        if (next.readyState === EventSource.CLOSED) {
          source = null;
          void recheck();
        }
      };
    };

    // The browser retries a dropped line itself. A refused stream (closed, or the Mac says no) is checked before it is retried.
    const recheck = async () => {
      const controller = new AbortController();
      try {
        const answer = await fetch(`/api/phone/terminal/${id}/stream${lastId ? `?after=${encodeURIComponent(lastId)}` : ''}`, { signal: controller.signal, headers: { accept: 'text/event-stream' } });
        controller.abort();
        if (disposed) return;
        if (answer.status === 401) return location.reload();
        if (answer.status === 404) return latest.current.onGone();
        if (answer.ok) return connect();
      } catch {
        controller.abort();
      }
      if (disposed) return;
      recheckTimer = setTimeout(() => void recheck(), RECHECK_MS);
    };

    const onVisible = () => {
      if (!document.hidden && !source && !ended) connect();
    };
    document.addEventListener('visibilitychange', onVisible);

    void (async () => {
      const [{ Terminal }, { FitAddon: Fit }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed) return;
      term = new Terminal({
        fontSize,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        cursorBlink: true,
        scrollback: 2_000,
        screenReaderMode: screenReader,
        theme: PALETTE[isDark() ? 'dark' : 'light'],
      });
      fit = new Fit();
      term.loadAddon(fit);
      term.open(el);
      // The phone's keyboard must not correct, capitalise or spell-check what is typed into a shell.
      const field = term.textarea;
      field?.setAttribute('autocapitalize', 'off');
      field?.setAttribute('autocorrect', 'off');
      field?.setAttribute('spellcheck', 'false');
      field?.setAttribute('autocomplete', 'off');
      field?.setAttribute('aria-label', 'Type in the terminal');
      term.onData((data) => typed(data));
      live.current.term = term;
      refit();
      connect();
    })();

    const observer = new ResizeObserver(() => refit());
    observer.observe(el);
    const theme = new MutationObserver(() => {
      if (term) term.options.theme = PALETTE[isDark() ? 'dark' : 'light'];
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    return () => {
      disposed = true;
      source?.close();
      clearTimeout(sizeTimer);
      clearTimeout(recheckTimer);
      document.removeEventListener('visibilitychange', onVisible);
      observer.disconnect();
      theme.disconnect();
      term?.dispose();
      // Typing not yet sent stays in its queue, so coming back to this terminal still sends it.
      live.current = {};
    };
    // The terminal is set up once per terminal (and per screen-reader choice); the rest is read through `latest` and the refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [terminal.id, screenReader]);

  useEffect(() => {
    const term = live.current.term;
    if (!term) return;
    term.options.fontSize = fontSize;
    live.current.refit?.();
  }, [fontSize]);

  const toggleCtrl = () => {
    ctrlRef.current = !ctrlRef.current;
    setCtrl(ctrlRef.current);
  };

  const key = (data: string) => {
    typed(data);
    focus();
  };

  const arrow = (letter: 'A' | 'B' | 'C' | 'D') => {
    const app = live.current.term?.modes.applicationCursorKeysMode ?? false;
    key(`\u001b${app ? 'O' : '['}${letter}`);
  };

  const paste = async () => {
    if (!navigator.clipboard?.readText) return onSaid('Paste is not available here. Press and hold the screen to paste.');
    try {
      const text = await navigator.clipboard.readText();
      if (text) live.current.queue?.type(text);
    } catch {
      onSaid('Paste is blocked here. Press and hold the screen to paste.');
    }
    focus();
  };

  const copy = async () => {
    const term = live.current.term;
    if (!term) return;
    const text = term.getSelection() || visibleText(term);
    if (!text.trim()) return onSaid('Nothing to copy yet.');
    try {
      await navigator.clipboard.writeText(text);
      onSaid('Copied.');
    } catch {
      onSaid('Copying is blocked here. Use Select text instead.');
    }
    focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={host} data-testid="terminal-screen" className="min-h-0 flex-1 overflow-hidden bg-ink-950 px-2 pt-2" />
      <TerminalKeys
        ctrl={ctrl}
        onCtrl={toggleCtrl}
        onKey={key}
        onArrow={arrow}
        onPaste={paste}
        onCopy={copy}
        onSelect={() => setSelected(allText(live.current.term))}
        onCtrlC={() => {
          ctrlRef.current = false;
          setCtrl(false);
          live.current.queue?.type('\u0003');
          focus();
        }}
      />
      {selected !== null && (
        <Dialog title="Select text" description="Press and hold the text to select part of it, then copy it." onClose={() => setSelected(null)} actions={<Button tone="go" onClick={() => setSelected(null)}>Done</Button>}>
          <pre tabIndex={0} className="select-text whitespace-pre-wrap break-all font-mono text-[13px] leading-5 text-ink-100">{selected || 'Nothing printed yet.'}</pre>
        </Dialog>
      )}
    </div>
  );
}

function visibleText(term: XTerm): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = 0; row < term.rows; row += 1) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? '');
  return lines.join('\n').replace(/\n+$/, '');
}

function allText(term: XTerm | undefined): string {
  if (!term) return '';
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = 0; row < buffer.length; row += 1) lines.push(buffer.getLine(row)?.translateToString(true) ?? '');
  return lines.join('\n').replace(/\n+$/, '');
}
