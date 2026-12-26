'use client';

import { useState } from 'react';
import { Code } from 'lucide-react';
import { Button } from '@/components/ui';
import type { IRNode } from '@/lib/ir/types';
import type { SnippetLine } from '@/lib/diagram-drift/snippet';
import { useDiagramStore } from '@/lib/state/store';

/**
 * Three lines of the code behind a node, fetched only when asked and kept in this component's state alone, so nothing
 * about the code is written to the project.
 */
export function NodeSnippet({ node }: { node: IRNode }) {
  const root = useDiagramStore((s) => s.generatedProjects.find((p) => p.id === s.activeProjectId)?.source?.root ?? null);
  const [lines, setLines] = useState<SnippetLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!node.source || !root) return null;

  const show = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/diagram-drift/snippet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rootPath: root, source: node.source }),
      });
      const body = (await res.json().catch(() => ({}))) as { lines?: SnippetLine[]; error?: string };
      if (!res.ok || !body.lines) throw new Error(body.error ?? 'That line could not be read.');
      setLines(body.lines);
    } catch (err) {
      setLines(null);
      setError(err instanceof Error ? err.message : 'That line could not be read.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {lines ? (
        <>
          <pre aria-label={`Code behind ${node.name}`} className="overflow-x-auto rounded-md border border-ink-700 bg-ink-950 p-2 font-mono text-[13px] leading-5 text-ink-200">
            {lines.map((line) => (
              <div key={line.number} className={line.current ? 'bg-accent/15 text-ink-100' : ''}>
                <span className="mr-2 select-none text-ink-400">{line.number}</span>
                {line.text || ' '}
              </div>
            ))}
          </pre>
          <Button tone="plain" icon={Code} onClick={() => setLines(null)}>
            Hide code
          </Button>
        </>
      ) : (
        <Button tone="plain" icon={Code} busy={busy} onClick={() => void show()}>
          Show code
        </Button>
      )}
      {error && <p role="status" className="text-[13px] text-danger">{error}</p>}
    </div>
  );
}
