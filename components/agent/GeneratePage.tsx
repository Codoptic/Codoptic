'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Layers3, Square } from 'lucide-react';
import { Segmented } from '@/components/ui';
import { MODE_ROUTES } from '@/components/shell/ModeToggle';
import { useDiagramStore } from '@/lib/state/store';
import { AgentPanel } from './AgentPanel';
import { CustomPromptPanel, type DiagramStyle } from './CustomPromptPanel';
import { MultiLayerPanel } from '@/components/multilayer/MultiLayerPanel';

export type GenerateKind = 'agent' | 'multi-layer' | 'custom-prompt';

const OUTPUTS = [
  { id: 'one', label: 'One diagram', icon: Square },
  { id: 'layers', label: 'Layers', icon: Layers3 },
] as const;
type Output = (typeof OUTPUTS)[number]['id'];

const TITLES: Record<'repo' | 'idea', { title: string; hint: string }> = {
  repo: {
    title: 'New diagram from a repository',
    hint: 'Point at a folder or a GitHub repository. One diagram, or layers you can move between.',
  },
  idea: {
    title: 'New diagram from an idea',
    hint: 'Describe what to draw. Answer a few questions, then get the diagram.',
  },
};

/**
 * One frame for every page that makes a new diagram: the repository pages (one diagram or layers)
 * and the idea page. Model, output choice and the back link sit in the same place on each.
 */
export function GeneratePage({ kind }: { kind: GenerateKind }) {
  const router = useRouter();
  const setMode = useDiagramStore((s) => s.setMode);
  // Plan keeps its own output choice, persisted by the panel; the repository pages use their URL.
  const [ideaStyle, setIdeaStyle] = useState<DiagramStyle>('single');
  const isIdea = kind === 'custom-prompt';
  const output: Output = isIdea ? (ideaStyle === 'multi-layer' ? 'layers' : 'one') : kind === 'multi-layer' ? 'layers' : 'one';
  const copy = TITLES[isIdea ? 'idea' : 'repo'];

  const choose = (next: Output) => {
    if (isIdea) {
      setIdeaStyle(next === 'layers' ? 'multi-layer' : 'single');
      return;
    }
    const target = next === 'layers' ? 'multi-layer' : 'agent';
    if (target === kind) return;
    setMode(target);
    router.push(MODE_ROUTES[target]);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-850 text-ink-100">
      <header className="shrink-0 space-y-3 border-b border-accent/15 px-4 py-3 sm:px-6">
        <Link
          href="/diagram"
          className="ui-target -ml-2 inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100"
        >
          <ArrowLeft size={16} strokeWidth={1.9} aria-hidden />
          Diagrams
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-medium text-ink-100">{copy.title}</h1>
            <p className="text-sm text-ink-400">{copy.hint}</p>
          </div>
          <Segmented
            label="Output"
            value={output}
            options={OUTPUTS}
            onChange={choose}
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
          {kind === 'custom-prompt' && (
            <CustomPromptPanel diagramStyle={ideaStyle} onDiagramStyleChange={setIdeaStyle} />
          )}
          {kind === 'agent' && <AgentPanel />}
          {kind === 'multi-layer' && <MultiLayerPanel />}
        </div>
      </div>
    </div>
  );
}
