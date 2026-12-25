'use client';

import { FileCode2 } from 'lucide-react';
import { codeSpaceSourceHref } from '@/lib/code-space/sourceLink';
import { parseSourceRef } from '@/lib/dsl/sourceRef';
import type { IRNode } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';

/**
 * The "Open source" action for a node that names a file. The repository root comes from the diagram's project (set when
 * the diagram was generated), so the node itself stores only its path and line. A link, so it is reachable with the
 * keyboard and announced as a link with its visible name.
 */
export function NodeSourceLink({ node }: { node: IRNode }) {
  const root = useDiagramStore((s) => s.generatedProjects.find((p) => p.id === s.activeProjectId)?.source?.root ?? null);
  if (!node.source) return null;
  // A diagram that was opened or typed by hand has no repository to open, but the path is still worth showing.
  if (!root) return <p className="break-all font-mono text-[13px] text-ink-300">Source: {node.source}</p>;
  const ref = parseSourceRef(node.source);
  const href = codeSpaceSourceHref({ root, file: ref.path, line: ref.line });
  return (
    <a
      href={href}
      className="ui-target inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-accent hover:bg-accent/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <FileCode2 size={16} aria-hidden />
      Open source
      <span className="sr-only"> for {node.name}</span>
    </a>
  );
}
