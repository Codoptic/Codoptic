'use client';

import { Code2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { quoteMermaidLabels } from '@/lib/markdown/mermaidLabels';

/** A diagram being typed or streamed is drawn once it stops changing, not on every letter. */
export const MERMAID_SETTLE_MS = 300;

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
  const [showSource, setShowSource] = useState(false);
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
          const result = await mermaid.render(`mermaid-${renderId}`, source).catch((error: unknown) => {
            // Brackets in a label are the usual reason. Quoted, the same diagram is drawn; its source is still shown as it was written.
            const again = quoteMermaidLabels(source);
            if (again === null) throw error;
            return mermaid.render(`mermaid-${renderId}`, again);
          });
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
    // Not drawn: the source, as a code block, with a short reason. Never a broken box or an error message on the page.
    if (unsafe) return <SourceBlock source={source} note="This diagram would load an outside file, so it is shown as its source." />;
    if (drawn.error) return <SourceBlock source={source} note="This diagram could not be drawn. Its source is below." title={drawn.error} />;
    if (!drawn.svg) return <div className="my-2 rounded-lg border border-ink-700 bg-ink-950 px-3 py-4 text-[13px] text-ink-400">Rendering diagram…</div>;
    return (
      <div className="group relative my-2 rounded-lg border border-ink-700 bg-ink-950">
        <div data-mermaid className="overflow-x-auto p-3 [&>svg]:mx-auto" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
        <button
          type="button"
          aria-pressed={showSource}
          aria-label={showSource ? 'Hide diagram source' : 'Show diagram source'}
          title={showSource ? 'Hide diagram source' : 'Show diagram source'}
          onClick={() => setShowSource((on) => !on)}
          className="absolute right-2 top-2 inline-flex h-7 items-center gap-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[12px] text-ink-300 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Code2 size={13} aria-hidden />
          Source
        </button>
        {showSource && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words border-t border-ink-700 p-3 font-mono text-[13px] leading-5 text-ink-200">{source}</pre>}
      </div>
    );
  }
}

/** A diagram that cannot be drawn, shown as a plain code block that says why. */
function SourceBlock({ source, note, title }: { source: string; note: string; title?: string }) {
  return (
    <div className="my-2">
      <p className="mb-1 text-[13px] text-ink-400" title={title}>{note}</p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-ink-700 bg-ink-950 p-3 font-mono text-[13px] leading-5 text-ink-100">{source}</pre>
    </div>
  );
}

/** The source inside a ```mermaid fence, from the `code` element Markdown made of it; null for any other block. */
export function mermaidSource(children: unknown): string | null {
  const child = Array.isArray(children) ? children[0] : children;
  const props = child && typeof child === 'object' && 'props' in child ? (child as { props: { className?: string; children?: unknown } }).props : null;
  if (!props || !/(?:^|\s)language-mermaid(?:\s|$)/.test(props.className ?? '')) return null;
  return String(Array.isArray(props.children) ? props.children.join('') : (props.children ?? '')).replace(/\n$/, '');
}
