'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Activity, ArrowRight, Code2, Settings2, Workflow } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ModeToggle, MODE_ROUTES } from '@/components/shell/ModeToggle';
import { shellPaletteCommands } from '@/components/shell/shellPaletteCommands';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import { TopBar } from '@/components/shell/TopBar';
import { RunBoard } from '@/components/runs/RunBoard';
import { AlertSettingsPage } from '@/components/alerts/AlertSettingsPage';
import { MonacoPanel } from '@/components/editor/MonacoPanel';
import { ExampleLoader } from '@/components/editor/ExampleLoader';
import { DiagramCanvas, type DiagramCanvasHandle } from '@/components/diagram/DiagramCanvas';
import { InspectorWorkspacePanel } from '@/components/inspector/InspectorWorkspacePanel';
import { AgentPanel } from '@/components/agent/AgentPanel';
import { CustomPromptPanel } from '@/components/agent/CustomPromptPanel';
import { MultiLayerPanel } from '@/components/multilayer/MultiLayerPanel';
import { LayerNavigator } from '@/components/multilayer/LayerNavigator';
import { CodeSpaceWorkspace } from '@/components/code-space/CodeSpaceWorkspace';
import { CodeSpaceWorkspaceEnhancements } from '@/components/code-space/CodeSpaceWorkspaceEnhancements';
import { flushDraftSave, stepHistory, storeHasFreshProject, useDiagramStore, type Mode } from '@/lib/state/store';
import { recoverCompletedGeneration } from '@/lib/state/generationRuntime';
import { hydrateProjectsFromCatalog } from '@/lib/state/projectStorage';
import { readUiPreferences, writeUiPreference } from '@/lib/state/uiPreferences';
import { copyPngToClipboard, downloadPng } from '@/lib/export/png';
import { downloadSvg } from '@/lib/export/svg';
import { printSvgDiagram } from '@/lib/export/print';
import logo from '@/public/logo.png';
import flowExample from '../examples/flow.txt';

/** The four places, in the order the shell's menu lists them. The landing page links to the same places. */
const PLACES: Array<{ href: string; title: string; description: string; icon: LucideIcon }> = [
  { href: '/code', title: 'Code', description: 'Give the agent a task on a project, then review its changes before you keep them.', icon: Code2 },
  { href: '/diagram', title: 'Diagrams', description: 'Write a diagram as code and see it drawn beside the source.', icon: Workflow },
  { href: '/runs', title: 'Runs', description: 'See what is running, what needs your answer and what has finished.', icon: Activity },
  { href: '/settings', title: 'Settings', description: 'Choose the AI provider, model and keys that each place uses.', icon: Settings2 },
];

export function CodopticWorkbench({ routeMode }: { routeMode?: Mode }) {
  const mode = useDiagramStore((s) => s.mode);
  const theme = useDiagramStore((s) => s.theme);
  const setMode = useDiagramStore((s) => s.setMode);
  const setTheme = useDiagramStore((s) => s.setTheme);
  const router = useRouter();
  const pathname = usePathname();
  const setDsl = useDiagramStore((s) => s.setDsl);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const hydrateUiPreferences = useDiagramStore((s) => s.hydrateUiPreferences);
  const applyDraft = useDiagramStore((s) => s.applyDraft);
  const canvasRef = useRef<DiagramCanvasHandle>(null);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [isEditorVisible, setIsEditorVisible] = useState(true);
  const [isInspectorVisible, setIsInspectorVisible] = useState(true);
  const [isCompactShell, setIsCompactShell] = useState(false);
  const [compactFocus, setCompactFocus] = useState<'editor' | 'workspace'>('editor');

  useEffect(() => {
    // Root Cause vs Logic: /diagram remount used to re-read localStorage over a
    // just-committed project. Skip that clobber when the store already holds it.
    if (!storeHasFreshProject()) hydrateUiPreferences();
    if (routeMode) setMode(routeMode);
    const preferences = readUiPreferences();
    if (typeof preferences.isEditorVisible === 'boolean') setIsEditorVisible(preferences.isEditorVisible);
    if (typeof preferences.isInspectorVisible === 'boolean') setIsInspectorVisible(preferences.isInspectorVisible);
  }, [hydrateUiPreferences, routeMode, setMode]);

  const onHardSave = useCallback(() => {
    void flushDraftSave();
  }, []);

  const onPrintDiagram = useCallback(() => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) return;
    void printSvgDiagram(svg, { title: 'Codoptic' });
  }, []);

  // Global undo / redo keyboard shortcut.
  // • Cmd+Z / Ctrl+Z  → undo the last diagram change (DSL edit or node drag)
  // • Cmd+Shift+Z / Ctrl+Shift+Z (or Ctrl+Y on Windows) → redo
  //
  // We defer to Monaco's own undo stack while the editor has focus so that
  // per-keystroke text undo continues to work as expected there.  Outside the
  // editor, Zundo's temporal store handles both DSL and override (node-drag)
  // history as a single unified undo stack.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const modKey = e.metaKey || e.ctrlKey;
      if (!modKey) return;

      const key = e.key.toLowerCase();
      const activeElement = document.activeElement as Element | null;

      // Let Monaco handle its own undo/redo when the editor has keyboard focus,
      // but still intercept save/print so the browser never falls back to the
      // page shell's default print/save actions.
      if (activeElement?.closest('.monaco-editor') && key !== 's' && key !== 'p') {
        return;
      }

      if (key === 's') {
        e.preventDefault();
        onHardSave();
      } else if (key === 'p') {
        e.preventDefault();
        onPrintDiagram();
      } else if (activeElement?.closest('input, textarea, select, [contenteditable="true"]')) {
        // A text field has its own undo.
        return;
      } else if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        stepHistory('undo');
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.metaKey)) {
        // Cmd+Shift+Z (Mac redo) and Ctrl+Y (Windows redo)
        e.preventDefault();
        stepHistory('redo');
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onHardSave, onPrintDiagram]);

  // Root Cause vs Logic: a browser refresh can still interrupt the last async
  // write, so we flush the draft one more time as the page is being hidden.
  useEffect(() => {
    const handlePageExit = () => {
      if (document.visibilityState !== 'hidden') return;
      void flushDraftSave();
    };

    window.addEventListener('beforeunload', handlePageExit);
    window.addEventListener('pagehide', handlePageExit);
    document.addEventListener('visibilitychange', handlePageExit);
    return () => {
      window.removeEventListener('beforeunload', handlePageExit);
      window.removeEventListener('pagehide', handlePageExit);
      document.removeEventListener('visibilitychange', handlePageExit);
    };
  }, []);

  // Async: after the fast synchronous localStorage hydration above, load the
  // IndexedDB draft and restore the latest persisted DSL + overrides. This is
  // the recovery path when localStorage is stale, missing, or quota-limited.
  useEffect(() => {
    async function hydrateDraft() {
      try {
        const { loadDraft, loadProjectCatalog } = await import('@/lib/cache/draftCache');
        await recoverCompletedGeneration();

        const catalog = await loadProjectCatalog();
        const stateAfterRecover = useDiagramStore.getState();
        if (
          catalog &&
          catalog.updatedAt > stateAfterRecover.stateUpdatedAt &&
          !storeHasFreshProject()
        ) {
          hydrateProjectsFromCatalog(catalog.projects, catalog.updatedAt);
          if (catalog.activeProjectId) {
            const active = catalog.projects.find((project) => project.id === catalog.activeProjectId);
            if (active) {
              useDiagramStore.getState().openProject({
                id: active.id,
                dsl: active.dsl,
                multiLayer: active.multiLayer,
                instructionMarkdown: active.instructionMarkdown,
              });
            }
          }
        }

        const state = useDiagramStore.getState();
        const key = state.activeProjectId ?? 'scratch';
        const draft = await loadDraft(key);
        if (!draft) return;

        const currentState = useDiagramStore.getState();
        if ((currentState.activeProjectId ?? 'scratch') !== key) return;
        applyDraft(draft);
      } catch {
        // Draft hydration is best-effort — never block the editor.
      } finally {
        setDraftHydrated(true);
      }
    }
    hydrateDraft();
  }, [applyDraft]);

  // Root Cause vs Logic: the starter example could win the race before the
  // IndexedDB draft had finished hydrating, which let a blank reload mask the
  // user's saved diagram. Wait for draft hydration to settle before seeding the
  // fallback example, and only seed it when there is still no persisted DSL.
  useEffect(() => {
    if (!draftHydrated) return;
    const preferences = readUiPreferences();
    const state = useDiagramStore.getState();
    if (preferences.dslText || state.dslText) return;
    setDsl(flowExample as unknown as string);
  }, [draftHydrated, setDsl]);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1535px)');
    const update = () => setIsCompactShell(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const onExportPng = useCallback(async () => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) return;
    await downloadPng(svg, 'diagram.png', { scale: 2, includeBackground: true });
  }, []);

  const onExportSvg = useCallback(() => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) return;
    downloadSvg(svg, 'diagram.svg', { includeBackground: true });
  }, []);

  const onCopyPng = useCallback(async () => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) throw new Error('The diagram is not ready yet.');
    await copyPngToClipboard(svg, { scale: 2, includeBackground: true });
  }, []);

  const onResetLayout = useCallback(() => {
    clearOverrides();
    setTimeout(() => canvasRef.current?.fitView(), 50);
  }, [clearOverrides]);

  const onFitView = useCallback(() => {
    canvasRef.current?.fitView();
  }, []);

  const onToggleEditor = useCallback(() => {
    if (isCompactShell) {
      if (isEditorVisible && isInspectorVisible && compactFocus === 'editor') {
        setIsEditorVisible(false);
        writeUiPreference('isEditorVisible', false);
        return;
      }
      setIsEditorVisible(true);
      writeUiPreference('isEditorVisible', true);
      setCompactFocus('editor');
      return;
    }
    setIsEditorVisible((value) => {
      const next = !value;
      writeUiPreference('isEditorVisible', next);
      return next;
    });
  }, [compactFocus, isCompactShell, isEditorVisible, isInspectorVisible]);

  const onToggleInspector = useCallback(() => {
    if (isCompactShell) {
      if (isEditorVisible && isInspectorVisible && compactFocus === 'workspace') {
        setIsInspectorVisible(false);
        writeUiPreference('isInspectorVisible', false);
        return;
      }
      setIsInspectorVisible(true);
      writeUiPreference('isInspectorVisible', true);
      setCompactFocus('workspace');
      return;
    }
    setIsInspectorVisible((value) => {
      const next = !value;
      writeUiPreference('isInspectorVisible', next);
      return next;
    });
  }, [compactFocus, isCompactShell, isEditorVisible, isInspectorVisible]);

  const showEditorPanel =
    isEditorVisible && (!isCompactShell || !isInspectorVisible || compactFocus === 'editor');
  const showInspectorPanel =
    isInspectorVisible && (!isCompactShell || !isEditorVisible || compactFocus === 'workspace');

  // Motivation vs Logic: once the viewport drops under the shared side-panel breakpoint, the shell keeps only one ancillary pane visible so the canvas stays dominant instead of squeezing three regions into unreadable slivers.
  const editorGridColumns = useMemo(
    () =>
      [
        showEditorPanel ? 'minmax(320px, 420px)' : null,
        'minmax(0, 1fr)',
        showInspectorPanel ? 'minmax(340px, 460px)' : null,
      ]
        .filter(Boolean)
        .join(' '),
    [showEditorPanel, showInspectorPanel],
  );

  // The palette reads this source when it opens, so the actions always match the page as it is then.
  useRegisterPaletteCommands(() =>
    shellPaletteCommands({
      mode,
      theme,
      go: (target) => {
        setMode(target);
        const href = MODE_ROUTES[target];
        if (pathname !== href) router.push(href);
      },
      toggleTheme: () => setTheme(theme === 'light' ? 'dark' : 'light'),
      editor:
        mode === 'editor'
          ? {
              isEditorVisible: showEditorPanel,
              isInspectorVisible: showInspectorPanel,
              onToggleEditor,
              onToggleInspector,
              onFitView,
              onResetLayout,
              onExportPng: () => void onExportPng(),
              onExportSvg,
              onCopyPng: () => void onCopyPng(),
            }
          : null,
    }),
  );

  // Motivation vs Logic: the shell owns product-level theming and fixed workspace regions so editor, canvas, and inspector read as one enterprise workbench while the canvas remains layout-contained.
  return (
    <div data-theme={theme} className="flex h-dvh flex-col-reverse overflow-hidden bg-ink-950 text-ink-100 md:flex-row">
      <ModeToggle />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {mode === 'editor' && <TopBar
        onExportPng={onExportPng}
        onExportSvg={onExportSvg}
        onCopyPng={onCopyPng}
        onResetLayout={onResetLayout}
        onFitView={onFitView}
        isEditorVisible={showEditorPanel}
        isInspectorVisible={showInspectorPanel}
        onToggleEditor={onToggleEditor}
        onToggleInspector={onToggleInspector}
      />}

      {mode === 'editor' ? (
        <main className="grid min-h-0 flex-1 bg-ink-850" style={{ gridTemplateColumns: editorGridColumns, gridTemplateRows: 'minmax(0, 1fr)' }}>
          {showEditorPanel && (
            <section className="flex min-w-0 min-h-0 overflow-hidden flex-col border-r border-accent/15 bg-ink-900">
              <div className="flex min-h-12 items-center justify-between border-b border-accent/15 bg-ink-950/78 px-3">
                <ExampleLoader />
              </div>
              <div className="flex-1 min-h-0">
                <MonacoPanel />
              </div>
            </section>
          )}
          <section className="flex min-h-0 min-w-0 flex-col overflow-hidden">
            <LayerNavigator />
            <div className="relative min-h-0 flex-1">
              <DiagramCanvas ref={canvasRef} />
            </div>
          </section>
          {showInspectorPanel && (
            <aside className="min-w-0 border-l border-accent/15 bg-ink-900">
              <InspectorWorkspacePanel diagramRef={canvasRef} />
            </aside>
          )}
        </main>
      ) : mode === 'multi-layer' ? (
        // Root Cause vs Logic: Multi Layer was reachable from the toggle but fell through to AgentPanel, so the dedicated pipeline UI never mounted. Keep it as an explicit shell branch while editor remains the rendering destination for generated layers.
        <main className="flex-1 min-h-0 overflow-hidden bg-ink-850">
          <MultiLayerPanel />
        </main>
      ) : mode === 'code-space' ? (
        // Motivation vs Logic: Code Space is a unifying IDE surface that reuses repo, editor, custom-app, and multilayer services, so it lives as a first-class shell mode without changing the existing page contracts.
        <>
          <CodeSpaceWorkspace />
          <CodeSpaceWorkspaceEnhancements />
        </>
      ) : mode === 'runs' ? (
        <main className="flex-1 min-h-0 overflow-hidden">
          <RunBoard />
        </main>
      ) : mode === 'settings' ? (
        <main className="flex-1 min-h-0 overflow-hidden">
          <AlertSettingsPage />
        </main>
      ) : mode === 'custom-prompt' ? (
        <main className="flex-1 min-h-0 overflow-hidden bg-ink-850">
          <CustomPromptPanel />
        </main>
      ) : (
        <main className="flex-1 min-h-0 overflow-hidden bg-ink-850">
          <AgentPanel />
        </main>
      )}
      </div>
    </div>
  );
}

export default function Page() {
  const router = useRouter();
  useRegisterPaletteCommands(() =>
    PLACES.map((place) => ({
      id: `place:${place.href}`,
      title: `Open ${place.title}`,
      group: 'Pages',
      keywords: [place.description],
      run: () => router.push(place.href),
    })),
  );

  return (
    <main className="min-h-screen bg-ink-950 text-ink-100">
      <header className="mx-auto flex max-w-5xl items-center px-4 pt-5 sm:px-6">
        <Link href="/" aria-label="Codoptic home" className="inline-flex items-center gap-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <span className="grid h-9 w-9 place-items-center overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
            <Image alt="" src={logo} className="h-full w-full object-contain" priority />
          </span>
          <span className="text-base font-semibold text-ink-100">Codoptic</span>
        </Link>
      </header>

      <section className="mx-auto max-w-5xl px-4 pb-10 pt-12 sm:px-6 sm:pb-12 sm:pt-20">
        <h1 className="max-w-3xl text-3xl font-semibold leading-tight text-ink-100 sm:text-4xl lg:text-5xl">
          One workbench for diagrams, code and the runs that change it.
        </h1>
        <p className="mt-4 max-w-prose text-base leading-7 text-ink-300 sm:text-lg">
          Draw a system as code, give an agent a task in your repository, and see every run it starts, including the ones that need your answer.
        </p>
      </section>

      <nav aria-label="Places" className="mx-auto grid max-w-5xl gap-3 px-4 pb-20 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
        {PLACES.map((place) => {
          const Icon = place.icon;
          return (
            <Link
              key={place.href}
              href={place.href}
              className="group flex min-h-32 flex-col gap-3 rounded-xl border border-ink-700 bg-ink-900 p-4 transition-colors duration-150 hover:border-accent/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex items-center gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent">
                  <Icon size={18} strokeWidth={1.9} aria-hidden />
                </span>
                <span className="text-base font-semibold text-ink-100">{place.title}</span>
                <ArrowRight size={16} aria-hidden className="ml-auto text-ink-400 transition-transform duration-150 group-hover:translate-x-0.5" />
              </span>
              <span className="text-sm leading-6 text-ink-300">{place.description}</span>
            </Link>
          );
        })}
      </nav>
    </main>
  );
}
