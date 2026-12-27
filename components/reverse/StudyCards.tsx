'use client';

import { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, GitBranch, Loader2 } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import { studyRefsFromToolCalls, type StudyRef } from '@/lib/reverse/studyRefs';
import { addStoredProject, writeActiveProjectId } from '@/lib/state/projectStorage';

interface StudyCardsProps {
  toolCalls: Parameters<typeof studyRefsFromToolCalls>[0];
  projectRoot: string;
}

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; markdown: string; diagram: string | null };

/** The studies this conversation's accepted specs produced. Each opens to its spec; its diagram opens in the diagram editor. */
export function StudyCards({ toolCalls, projectRoot }: StudyCardsProps) {
  const refs = useMemo(() => studyRefsFromToolCalls(toolCalls), [toolCalls]);
  if (!refs.length) return null;
  return (
    <section aria-label="Studies" className="space-y-2 text-[13px]">
      {refs.map((study) => (
        <StudyCard key={`${study.target}/${study.spec}`} study={study} projectRoot={projectRoot} />
      ))}
    </section>
  );
}

function StudyCard({ study, projectRoot }: { study: StudyRef; projectRoot: string }) {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'idle' });

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || load.state === 'ready' || load.state === 'loading') return;
    setLoad({ state: 'loading' });
    try {
      const response = await fetchWithTimeout(`/api/reverse/studies?target=${encodeURIComponent(study.target)}&study=${encodeURIComponent(study.spec)}`);
      const body = (await response.json()) as { markdown?: string; diagram?: string | null; error?: string };
      if (!response.ok || typeof body.markdown !== 'string') throw new Error(body.error ?? 'The study could not be read.');
      setLoad({ state: 'ready', markdown: body.markdown, diagram: body.diagram ?? null });
    } catch (error) {
      setLoad({ state: 'error', message: (error as Error).message || 'The study could not be read.' });
    }
  };

  const openDiagram = (dsl: string) => {
    const saved = addStoredProject(`${study.title} diagram`.slice(0, 80), dsl, undefined, undefined, { root: projectRoot, commit: null });
    writeActiveProjectId(saved.id);
    window.location.assign('/diagram');
  };

  return (
    <div className="rounded-xl border border-ink-700 bg-ink-850">
      <div className="flex min-h-12 items-center gap-2 px-3 py-1.5">
        <BookOpen size={16} aria-hidden className="shrink-0 text-accent-cool" />
        <p className="min-w-0 flex-1 truncate font-semibold text-ink-100">{study.title}</p>
        <IconButton icon={open ? ChevronUp : ChevronDown} label={open ? 'Hide the spec' : 'Read the spec'} tip={open ? 'Hide the spec' : 'Read the spec'} tone="change" pressed={open} onClick={() => void toggle()} />
      </div>
      {open && (
        <div className="space-y-2 border-t border-ink-700 px-3 py-2">
          {load.state === 'loading' && (
            <p className="flex items-center gap-2 text-ink-400">
              <Loader2 size={16} aria-hidden className="animate-spin" /> Reading the spec
            </p>
          )}
          {load.state === 'error' && (
            <p role="alert" className="text-danger">
              {load.message}
            </p>
          )}
          {load.state === 'ready' && (
            <>
              {load.diagram && (
                <Button icon={GitBranch} tone="change" onClick={() => openDiagram(load.diagram as string)}>
                  Open the diagram
                </Button>
              )}
              <div className="max-h-[60vh] overflow-auto rounded-lg bg-ink-900 px-3 py-2">
                <MarkdownRenderer markdown={load.markdown} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
