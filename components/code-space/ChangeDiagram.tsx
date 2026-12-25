'use client';

import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import { codeSpaceSourceHref } from '@/lib/code-space/sourceLink';
import { parseSourceRef } from '@/lib/dsl/sourceRef';
import type { ChangeGraphResult, DiagramView } from '@/lib/code-space/changeDiagram/changeGraph';
import { compile } from '@/lib/dsl/compiler';
import { layout, type LayoutResult } from '@/lib/layout/elk';
import { buildScene } from '@/lib/render/svgScene';
import { addStoredProject, writeActiveProjectId } from '@/lib/state/projectStorage';

export interface ChangeDiagramChange {
  filePath: string;
  beforeContent: string;
  deleted?: boolean;
}

interface Props {
  projectRoot: string;
  projectName?: string;
  changes: ChangeDiagramChange[];
}

const VIEWS: Array<{ id: DiagramView; label: string }> = [
  { id: 'before', label: 'Before' },
  { id: 'after', label: 'After' },
  { id: 'both', label: 'Both in one' },
];

type Load =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; graph: ChangeGraphResult };

const MARK_WORD = { added: 'added', removed: 'removed', changed: 'changed', unchanged: 'linked' } as const;

async function loadGraph(projectRoot: string, changes: ChangeDiagramChange[]): Promise<Load> {
  try {
    const response = await fetchWithTimeout('/api/code-space/change-diagram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rootPath: projectRoot,
        changes: changes.map((change) => ({ path: change.filePath, beforeContent: change.beforeContent, deleted: change.deleted === true })),
      }),
      timeoutMs: 30_000,
    });
    const data = (await response.json().catch(() => null)) as (ChangeGraphResult & { error?: string }) | null;
    if (!response.ok || !data) return { state: 'error', message: data?.error ?? 'The change diagram could not be built.' };
    return { state: 'ready', graph: data };
  } catch {
    return { state: 'error', message: 'The change diagram could not be built. Check that Codoptic is still running.' };
  }
}

/** Entry under the run header: a button that opens the change diagram for the session's applied changes. */
export function ChangeDiagramEntry({ projectRoot, projectName, changes }: Props) {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const count = new Set(changes.map((change) => change.filePath)).size;

  // Builds the graph each time the diagram opens, and again if the session's changes change while it is open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoad({ state: 'loading' });
    void loadGraph(projectRoot, changes).then((next) => {
      if (!cancelled) setLoad(next);
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectRoot, changes]);

  if (count === 0) return null;
  return (
    <section aria-label="Change diagram" className="border-b border-ink-700 px-3 py-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-8 items-center rounded-md border border-ink-700 bg-ink-900 px-3 text-[13px] text-ink-100 hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {open ? 'Hide the change diagram' : 'See the change as a diagram'}
        <span className="ml-2 text-ink-400">{count} {count === 1 ? 'file' : 'files'}</span>
      </button>
      {open ? <ChangeDiagramBody projectRoot={projectRoot} projectName={projectName} load={load} /> : null}
    </section>
  );
}

function ChangeDiagramBody({ projectRoot, projectName, load }: { projectRoot: string; projectName?: string; load: Load }) {
  const [view, setView] = useState<DiagramView>('both');
  if (load.state === 'idle' || load.state === 'loading') {
    return <p className="mt-2 text-[13px] text-ink-300" role="status">Building the diagram from the files…</p>;
  }
  if (load.state === 'error') return <p className="mt-2 text-[13px] text-danger" role="alert">{load.message}</p>;
  const graph = load.graph;
  if (graph.status === 'empty') return <p className="mt-2 text-[13px] text-ink-300">{graph.message}</p>;
  if (graph.status === 'too_large') return <p className="mt-2 text-[13px] text-ink-300">{graph.message}</p>;
  return (
    <DiagramReady
      graph={graph}
      view={view}
      onView={setView}
      projectRoot={projectRoot}
      projectName={projectName}
    />
  );
}

function DiagramReady({
  graph,
  view,
  onView,
  projectRoot,
  projectName,
}: {
  graph: Extract<ChangeGraphResult, { status: 'ok' }>;
  view: DiagramView;
  onView: (view: DiagramView) => void;
  projectRoot: string;
  projectName?: string;
}) {
  const dsl = graph.dsl[view];
  const [scene, setScene] = useState<{ svg: ReactElement; defs: string } | null>(null);
  // Node id to the file it stands for, so a click on a drawn node opens that file.
  const [sourceById, setSourceById] = useState<Map<string, string>>(new Map());
  const [renderError, setRenderError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setScene(null);
    setRenderError(null);
    if (!dsl) return undefined;
    const compiled = compile(dsl);
    void layout(compiled).then((result: LayoutResult) => {
      if (cancelled) return;
      const built = buildScene(compiled, result, { theme: 'dark' });
      setSourceById(new Map(compiled.nodes.flatMap((node) => (node.source ? [[node.id, node.source] as const] : []))));
      const pad = 16;
      const { x, y, width, height } = built.bbox;
      setScene({
        defs: built.defsHtml,
        svg: (
          <svg
            role="img"
            aria-label={`Diagram of the change, ${view} view`}
            viewBox={`${x - pad} ${y - pad} ${width + pad * 2} ${height + pad * 2}`}
            className="h-auto w-full"
          >
            <defs dangerouslySetInnerHTML={{ __html: built.defsHtml }} />
            {built.layers}
          </svg>
        ),
      });
    }).catch(() => {
      if (!cancelled) setRenderError('The diagram could not be drawn. The file list below still shows every change.');
    });
    return () => {
      cancelled = true;
    };
  }, [dsl, view]);

  const openInEditor = () => {
    if (!dsl) return;
    const name = `Change in ${projectName || 'project'} ${new Date().toLocaleString('en-AU')}`.slice(0, 80);
    const saved = addStoredProject(name, dsl, undefined, undefined, { root: projectRoot, commit: null });
    writeActiveProjectId(saved.id);
    window.location.assign('/diagram');
  };

  const nodeLinks = useMemo(() => graph.nodes.filter((node) => (view === 'before' ? node.inBefore : view === 'after' ? node.inAfter : true)), [graph.nodes, view]);

  return (
    <div className="mt-2 space-y-2">
      <div role="group" aria-label="Which version to show" className="flex flex-wrap gap-1">
        {VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={view === item.id}
            onClick={() => onView(item.id)}
            className={`h-8 rounded-md border px-3 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
              view === item.id ? 'border-accent text-ink-50' : 'border-ink-700 text-ink-200 hover:border-accent'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <p className="text-[13px] text-ink-300">
        Marks: + added, − removed, ~ changed. Green links were added, red dashed links were removed. Files {graph.droppedNeighbours > 0 ? `(${graph.droppedNeighbours} linked files left out to fit)` : ''}
      </p>
      {!dsl ? (
        <p className="text-[13px] text-ink-300">
          {view === 'before' ? 'Nothing existed before this run, so there is no before picture.' : 'Nothing exists after this run, so there is no after picture.'}
        </p>
      ) : renderError ? (
        <p className="text-[13px] text-danger" role="alert">{renderError}</p>
      ) : scene ? (
        <div
          className="max-h-[360px] overflow-auto rounded-md border border-ink-700 bg-ink-950 p-2"
          onClick={(event) => {
            // A click on a drawn file opens it, the same as its link in the list below.
            const hit = (event.target as Element).closest?.('[data-kind="node"][data-id]');
            const source = hit ? sourceById.get(hit.getAttribute('data-id') ?? '') : undefined;
            if (!source) return;
            const ref = parseSourceRef(source);
            window.location.assign(codeSpaceSourceHref({ root: projectRoot, file: ref.path, line: ref.line }));
          }}
        >
          {scene.svg}
        </div>
      ) : (
        <p className="text-[13px] text-ink-300" role="status">Drawing…</p>
      )}
      <ul className="space-y-1 text-[13px]" aria-label="Files in this view">
        {nodeLinks.map((node) => (
          <li key={node.path} className="flex flex-wrap items-baseline gap-2">
            <span className="w-16 shrink-0 text-ink-400">{MARK_WORD[node.status]}</span>
            {node.status === 'removed' ? (
              <span className="break-all font-mono text-ink-300">{node.path}</span>
            ) : (
              <a
                href={codeSpaceSourceHref({ root: projectRoot, file: node.path, line: null })}
                className="break-all font-mono text-ink-100 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {node.path}
              </a>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={openInEditor}
        disabled={!dsl}
        className="inline-flex h-8 items-center rounded-md border border-ink-700 bg-ink-900 px-3 text-[13px] text-ink-100 hover:border-accent disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        Open in the diagram editor
      </button>
    </div>
  );
}
