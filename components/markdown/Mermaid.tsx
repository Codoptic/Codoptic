'use client';

import { AlertTriangle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

let modulePromise: Promise<typeof import('mermaid')> | null = null;
let initialisedTheme: 'dark' | 'light' | null = null;

async function loadMermaid(theme: 'dark' | 'light') {
  modulePromise ??= import('mermaid');
  const mermaid = (await modulePromise).default;
  if (initialisedTheme !== theme) {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: theme === 'light' ? 'default' : 'dark' });
    initialisedTheme = theme;
  }
  return mermaid;
}

/**
 * A diagram can name a picture or a style sheet, and drawing it would fetch that address. Words from a model or from
 * outside could put data in the address, so such a diagram is shown as its source instead.
 */
export const fetchesWhenDrawn = (source: string): boolean => /<\s*(?:img|image)\b|\bimg\s*:|url\s*\(|@import/i.test(source);

/** The theme of the page around an element, followed as it changes. */
function usePageTheme(element: HTMLElement | null): 'dark' | 'light' {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  useEffect(() => {
    const page = element?.closest('[data-theme]');
    if (!page) return;
    const read = () => setTheme(page.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
    read();
    const observer = new MutationObserver(read);
    observer.observe(page, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [element]);
  return theme;
}

export function MermaidDiagram({ source, theme: asked, settleMs = 0 }: { source: string; /** Left out, the diagram follows the page's theme. */ theme?: 'dark' | 'light'; /** Waits this long after the last change, for a diagram being typed. */ settleMs?: number }) {
  const [drawn, setDrawn] = useState<{ svg?: string; error?: string }>({});
  const renderId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const unsafe = fetchesWhenDrawn(source);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const page = usePageTheme(element);
  const theme = asked ?? page;

  useEffect(() => {
    if (unsafe) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const mermaid = await loadMermaid(theme);
          const result = await mermaid.render(`mermaid-${renderId}`, source);
          if (!cancelled) setDrawn({ svg: result.svg });
        } catch (error) {
          if (!cancelled) setDrawn({ error: error instanceof Error ? error.message : String(error) });
        }
      })();
    }, settleMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [renderId, source, theme, settleMs, unsafe]);

  // One outer box in every state, so the theme is read from where the diagram stands.
  return <div ref={setElement}>{body()}</div>;

  function body() {
    if (unsafe || drawn.error) {
      return (
        <div className="my-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-[13px] text-ink-200">
          <p className="mb-2 flex items-center gap-2 font-semibold text-warn">
            <AlertTriangle size={14} aria-hidden />
            {unsafe ? 'This diagram would load an outside file, so it is not drawn.' : 'Mermaid render failed'}
          </p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono leading-5">{unsafe ? source : `${drawn.error}\n\n${source}`}</pre>
        </div>
      );
    }
    if (!drawn.svg) return <div className="my-2 rounded-lg border border-ink-700 bg-ink-950 px-3 py-4 text-[13px] text-ink-400">Rendering diagram…</div>;
    return <div data-mermaid className="my-2 overflow-x-auto rounded-lg border border-ink-700 bg-ink-950 p-3 [&>svg]:mx-auto" dangerouslySetInnerHTML={{ __html: drawn.svg }} />;
  }
}

/** The source inside a ```mermaid fence, from the `code` element Markdown made of it; null for any other block. */
export function mermaidSource(children: unknown): string | null {
  const child = Array.isArray(children) ? children[0] : children;
  const props = child && typeof child === 'object' && 'props' in child ? (child as { props: { className?: string; children?: unknown } }).props : null;
  if (!props || !/(?:^|\s)language-mermaid(?:\s|$)/.test(props.className ?? '')) return null;
  return String(Array.isArray(props.children) ? props.children.join('') : (props.children ?? '')).replace(/\n$/, '');
}
