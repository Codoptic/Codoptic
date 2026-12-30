'use client';

import { Fragment, useMemo, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import type { Pluggable } from 'unified';
import { markdownParts } from '@/lib/markdown/bounds';
import { htmlSanitizeSchema } from '@/lib/markdown/html';
import type { Components } from 'react-markdown';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { webAddress } from '@/lib/security/webAddress';
import { ExternalLink, FileText } from 'lucide-react';
import { MERMAID_SETTLE_MS, MermaidDiagram, mermaidSource } from './Mermaid';
import { remarkAsTyped, remarkHtmlAsText, remarkLiteralIntraword } from '@/components/composer/asTyped';
import { ReferenceChip, referenceOf, remarkReferences, type ReferenceKind, type ReferenceNames } from '@/components/composer/references';
import {
  buildMarkdownAssetUrl,
  resolveMarkdownLinkTarget,
  slugifyMarkdownHeading,
} from '@/lib/code-space/markdownPaths';

/** Link definitions alone in a block show nothing; they are passed on to the text after them, so the links in it still resolve. */
const DEFINITIONS_ONLY = /^(\s*\[[^\]\n]+\]:[^\n]*(\n|$))+$/;
function withDefinitionsCarried(parts: ReturnType<typeof markdownParts>): ReturnType<typeof markdownParts> {
  const out: ReturnType<typeof markdownParts> = [];
  let carried = '';
  for (const part of parts) {
    if (part.kind === 'markdown' && DEFINITIONS_ONLY.test(part.text)) {
      carried += part.text.endsWith('\n') ? part.text : `${part.text}\n`;
      continue;
    }
    if (carried) {
      out.push(part.kind === 'markdown' ? { ...part, text: `${carried}\n${part.text}` } : { kind: 'markdown', text: carried, start: part.start });
      carried = '';
      if (part.kind === 'markdown') continue;
    }
    out.push(part);
  }
  if (carried) out.push({ kind: 'markdown', text: carried, start: parts.at(-1)?.start ?? 0 });
  return out;
}

function flattenText(children: ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children);
  if (Array.isArray(children)) return children.map(flattenText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return flattenText((children as { props: { children?: React.ReactNode } }).props.children);
  }
  return '';
}

function InlineCode({ children }: { children?: ReactNode }) {
  return <code className="rounded border border-ink-700 bg-ink-850 px-1.5 py-0.5 font-mono text-[0.92em] text-accent-cool">{children}</code>;
}

function MarkdownCodeBlock({ children, theme }: { children?: ReactNode; theme?: 'dark' | 'light' }) {
  const child = Array.isArray(children) ? children[0] : children;
  const codeElement = child && typeof child === 'object' && 'props' in child
    ? (child as ReactElement<{ className?: string; children?: ReactNode }>)
    : null;
  const className = codeElement?.props.className ?? '';
  const language = className.replace(/^language-/, '');

  if (language === 'mermaid') {
    return <MermaidDiagram source={flattenText(codeElement?.props.children ?? child)} theme={theme} settleMs={MERMAID_SETTLE_MS} />;
  }

  return (
    <pre className="my-4 overflow-x-auto rounded-lg border border-ink-700 bg-ink-950 p-3 text-[13px] leading-6 text-ink-100 shadow-inner">
      <code className={`${className} font-mono`}>{codeElement?.props.children ?? children}</code>
    </pre>
  );
}

/** A heading. A class from the Markdown (remark's sr-only on the Footnotes label) is kept, so it stays hidden where it should. */
function renderHeading(level: 1 | 2 | 3 | 4 | 5 | 6, children: ReactNode, extra?: string) {
  const text = flattenText(children);
  const id = slugifyMarkdownHeading(text);
  const spacing =
    level === 1
      ? 'mb-4 mt-1'
      : level === 2
        ? 'mb-3 mt-6'
        : level === 3
          ? 'mb-2 mt-5'
          : 'mb-2 mt-4';
  const base = `${spacing} font-semibold text-ink-100${extra ? ` ${extra}` : ''}`;
  if (level === 1) return <h1 id={id} className={`${base} text-2xl tracking-tight`}>{children}</h1>;
  if (level === 2) return <h2 id={id} className={`${base} border-b border-ink-700 pb-2 text-lg`}>{children}</h2>;
  if (level === 3) return <h3 id={id} className={`${base} text-base`}>{children}</h3>;
  if (level === 4) return <h4 id={id} className={`${base} text-sm text-ink-300`}>{children}</h4>;
  if (level === 5) return <h5 id={id} className={`${base} text-sm`}>{children}</h5>;
  return <h6 id={id} className={`${base} text-[13px] text-ink-300`}>{children}</h6>;
}

export interface MarkdownRendererProps {
  markdown: string;
  theme?: 'dark' | 'light';
  className?: string;
  contentClassName?: string;
  componentsOverride?: Partial<Components>;
  /** Shows `/skill` and tool-server words as blue links; `onReference` makes them open something. */
  references?: ReferenceNames;
  /** A person's own words: anything like HTML is shown as typed. */
  asTyped?: boolean;
  onReference?: (kind: ReferenceKind, name: string) => void;
  currentFilePath?: string;
  rootPath?: string;
  onOpenFile?: (filePath: string, options?: { preview?: boolean }) => void;
}

export function MarkdownRenderer({
  markdown,
  theme,
  className = '',
  contentClassName = '',
  componentsOverride,
  references,
  asTyped,
  onReference,
  currentFilePath = '',
  rootPath = '',
  onOpenFile,
}: MarkdownRendererProps) {
  const components = useMemo<Components>(() => {
    return {
      h1: ({ children, className }) => renderHeading(1, children, typeof className === 'string' ? className : undefined),
      h2: ({ children, className }) => renderHeading(2, children, typeof className === 'string' ? className : undefined),
      h3: ({ children, className }) => renderHeading(3, children, typeof className === 'string' ? className : undefined),
      h4: ({ children, className }) => renderHeading(4, children, typeof className === 'string' ? className : undefined),
      h5: ({ children, className }) => renderHeading(5, children, typeof className === 'string' ? className : undefined),
      h6: ({ children, className }) => renderHeading(6, children, typeof className === 'string' ? className : undefined),
      p: ({ children }) => <p className="my-3 leading-7 text-ink-200">{children}</p>,
      a: ({ children, href = '' }) => {
        // A javascript: link (react-markdown empties its address) is not a link: its words stay, without a clickable element that does nothing.
        if (!href.trim() || /^\s*javascript:/i.test(href)) return <span>{children}</span>;
        const target = resolveMarkdownLinkTarget(currentFilePath, href);
        const isInternalFile = target?.kind === 'file';
        const isAnchor = target?.kind === 'anchor';
        const isExternal = target?.kind === 'external';
        const label = flattenText(children);

        const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
          if (isExternal) return;
          event.preventDefault();
          if (isAnchor) {
            const anchor = target.hash ? document.getElementById(target.hash) : null;
            anchor?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
          }
          if (isInternalFile && onOpenFile) {
            onOpenFile(target.path, { preview: target.path.toLowerCase().endsWith('.md') });
          }
        };

        return (
          <a
            className="inline-flex items-center gap-1 text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent"
            href={isExternal ? webAddress(target.href) ?? undefined : href}
            onClick={handleClick}
            rel={isExternal ? 'noreferrer' : undefined}
            target={isExternal ? '_blank' : undefined}
            title={label}
          >
            {children}
            {isExternal && <ExternalLink size={12} className="opacity-70" />}
            {isInternalFile && <FileText size={12} className="opacity-70" />}
          </a>
        );
      },
      ul: ({ children }) => <ul className="my-3 list-disc space-y-2 pl-5 text-ink-200">{children}</ul>,
      ol: ({ children, start }) => <ol start={start} className="my-3 list-decimal space-y-2 pl-5 text-ink-200">{children}</ol>,
      li: ({ children }) => <li className="pl-1 leading-7">{children}</li>,
      blockquote: ({ children }) => (
        <blockquote className="my-4 border-l-2 border-accent/70 bg-accent/10 px-4 py-2 text-ink-200">{children}</blockquote>
      ),
      hr: () => <hr className="my-6 border-ink-700" />,
      table: ({ children }) => (
        <div className="my-4 overflow-x-auto rounded-lg border border-ink-700">
          <table className="min-w-full divide-y divide-ink-700 text-left text-[13px]">{children}</table>
        </div>
      ),
      thead: ({ children }) => <thead className="bg-ink-850 text-ink-100">{children}</thead>,
      tbody: ({ children }) => <tbody className="divide-y divide-ink-700">{children}</tbody>,
      th: ({ children }) => <th className="px-3 py-2 font-semibold">{children}</th>,
      td: ({ children }) => <td className="px-3 py-2 align-top text-ink-200">{children}</td>,
      pre: ({ children }) => <MarkdownCodeBlock theme={theme}>{children}</MarkdownCodeBlock>,
      code: ({ children }) => <InlineCode>{children}</InlineCode>,
      img: ({ alt, src: rawSrc }) => {
        // React 19 types allow a Blob src; markdown images are always URLs or paths.
        const src = typeof rawSrc === 'string' ? rawSrc : '';
        const resolvedSrc = rootPath ? buildMarkdownAssetUrl(rootPath, currentFilePath, src) ?? src : src;
        const caption = alt?.trim() ?? '';
        return (
          <span className="my-4 block space-y-2">
            {/* Motivation vs Logic: Markdown images should behave like IDE previews, so local assets resolve through the workspace asset route instead of leaking raw filesystem paths into the browser. */}
            {/* Root Cause vs Logic: plain <img> tags cannot safely load project-relative files from an arbitrary repo path; the preview needs a guarded endpoint that serves only the requested asset. */}
            <img alt={alt ?? ''} className="max-w-full rounded-lg border border-ink-700 bg-ink-900" src={resolvedSrc} />
            {caption && <span className="block text-[13px] text-ink-400">{caption}</span>}
          </span>
        );
      },
      del: ({ children }) => <del className="text-ink-400">{children}</del>,
      input: ({ checked, ...props }) => {
        if (props.type !== 'checkbox') return <input {...props} />;
        return <input checked={checked} className="mr-2 accent-[rgb(var(--accent))]" readOnly type="checkbox" />;
      },
    };
  }, [currentFilePath, onOpenFile, rootPath, theme]);

  const mergedComponents = useMemo<Components>(() => {
    const merged = { ...components, ...componentsOverride };
    const Pre = componentsOverride?.pre;
    // A caller's own code block must not take the diagrams away with it, as the chat's did.
    if (typeof Pre === 'function') {
      merged.pre = (props) => {
        const source = mermaidSource(props.children);
        return source === null ? <Pre {...props} /> : <MermaidDiagram source={source} theme={theme} settleMs={MERMAID_SETTLE_MS} />;
      };
    }
    const Link = merged.a;
    if (references && typeof Link === 'function') {
      merged.a = (props) => {
        const found = referenceOf(props.href ?? '');
        if (!found) return <Link {...props} />;
        return <ReferenceChip kind={found.kind} onOpen={onReference && (() => onReference(found.kind, found.name))}>{props.children}</ReferenceChip>;
      };
    }
    return merged;
  }, [components, componentsOverride, theme, references, onReference]);

  // The save marker a workflow draft leaves for the next reply is for the app, not the person: it is not shown.
  const parts = useMemo(() => withDefinitionsCarried(markdownParts(markdown.replace(/<!-- workflow-save-pending \{[\s\S]*?\} -->/g, ''))), [markdown]);
  const remarkPlugins = useMemo(
    () => [[remarkGfm, { singleTilde: false }], remarkLiteralIntraword, asTyped ? remarkAsTyped : remarkHtmlAsText, ...(references ? [remarkReferences(references)] : [])] as Pluggable[],
    [asTyped, references],
  );

  return (
    <article className={`${className} break-words text-sm leading-7 text-ink-100`}>
      <div className={contentClassName}>
        {parts.map((part, index) => part.kind === 'plain' ? (
          // Too costly to parse as Markdown: its own words, every character, so nothing is lost (lib/markdown/bounds.ts).
          <p key={index} className="my-3 whitespace-pre-wrap break-words leading-7 text-ink-200">{part.text}</p>
        ) : (
          <Fragment key={index}>
            <ReactMarkdown components={mergedComponents} rehypePlugins={[[rehypeSanitize, htmlSanitizeSchema]]} remarkPlugins={remarkPlugins}>
              {part.text}
            </ReactMarkdown>
          </Fragment>
        ))}
      </div>
    </article>
  );
}
