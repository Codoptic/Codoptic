'use client';

import { useMemo, useState } from 'react';
import { tokensFromCss, tokensFromDesignMd, tokensFromTailwind, type ImportedTokens } from '@/lib/codesign/agent/designSystem';
import type { PanelProps } from './types';

/** Reads colours, type and spacing from CSS, a Tailwind theme or a DESIGN.md. Shows what was found, then applies it as one step. */
export function ImportTab({ design, apply }: PanelProps) {
  const [kind, setKind] = useState<'css' | 'tailwind' | 'design-md'>('css');
  const [text, setText] = useState('');
  const found: ImportedTokens | null = useMemo(() => {
    if (!text.trim()) return null;
    return kind === 'css' ? tokensFromCss(text) : kind === 'tailwind' ? tokensFromTailwind(text) : tokensFromDesignMd(text);
  }, [kind, text]);
  return (
    <section className="space-y-3 p-3 text-sm text-ink-100" aria-label="Design system import">
      <label className="block text-ink-300" htmlFor="import-kind">What you are pasting</label>
      <select id="import-kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="min-h-9 w-full rounded-md border border-ink-700 bg-ink-950 px-2 md:min-h-0 md:py-1">
        <option value="css">CSS variables</option>
        <option value="tailwind">Tailwind theme</option>
        <option value="design-md">DESIGN.md</option>
      </select>
      <textarea
        aria-label="Paste the design system text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) void file.text().then(setText);
        }}
        onDragOver={(e) => e.preventDefault()}
        rows={8}
        placeholder="Paste CSS, a Tailwind theme or a DESIGN.md here, or drop a file."
        className="w-full rounded-md border border-ink-700 bg-ink-950 p-2 font-mono text-xs"
      />
      {found ? (
        <div className="space-y-2">
          <p role="status">Found {found.tokens.length} {found.tokens.length === 1 ? 'value' : 'values'}{found.refused.length ? `, ${found.refused.length} not taken` : ''}.</p>
          <ul className="max-h-48 space-y-1 overflow-auto font-mono text-xs text-ink-300">
            {found.tokens.map((t) => (
              <li key={t.name} className="flex items-center gap-2">
                {t.kind === 'colour' ? <span aria-hidden className="inline-block h-3 w-3 rounded-sm border border-ink-700" style={{ background: t.value }} /> : null}
                <span>{t.name}</span><span className="text-ink-500">{t.value}</span>
              </li>
            ))}
          </ul>
          {found.refused.length ? <ul className="text-xs text-ink-400">{found.refused.map((r) => <li key={r.name}>{r.name}: {r.reason}</li>)}</ul> : null}
          <button
            type="button"
            disabled={found.tokens.length === 0}
            onClick={() => apply(found.tokens.map((token) => ({ op: 'token.put', token })), `Import a design system from ${kind === 'design-md' ? 'DESIGN.md' : kind === 'css' ? 'CSS' : 'Tailwind'}`)}
            className="min-h-9 w-full rounded-md bg-accent px-3 text-ink-950 disabled:opacity-50 md:min-h-0 md:py-1.5"
          >
            Apply {found.tokens.length} to {design.title}
          </button>
        </div>
      ) : null}
    </section>
  );
}
