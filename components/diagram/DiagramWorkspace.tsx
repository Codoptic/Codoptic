'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { Code2, Network, SlidersHorizontal, X } from 'lucide-react';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import { diagramPaletteCommands } from '@/components/shell/shellPaletteCommands';
import { TopBar } from '@/components/shell/TopBar';
import { MonacoPanel } from '@/components/editor/MonacoPanel';
import { ExampleLoader } from '@/components/editor/ExampleLoader';
import { ExportDialog } from '@/components/inspector/ExportDialog';
import { InspectorWorkspacePanel } from '@/components/inspector/InspectorWorkspacePanel';
import { LayerNavigator } from '@/components/multilayer/LayerNavigator';
import { IconButton, Segmented } from '@/components/ui';
import { DiagramCanvas, type DiagramCanvasHandle } from './DiagramCanvas';
import { useDrawerFocus } from './useDrawerFocus';
import { useDiagramStore } from '@/lib/state/store';
import { readUiPreferences, writeUiPreference } from '@/lib/state/uiPreferences';
import { copyPngToClipboard, downloadPng } from '@/lib/export/png';
import { downloadSvg } from '@/lib/export/svg';

/**
 * Wide (1024px and up): code, canvas and details side by side; the side panels collapse and resize.
 * Drawer (768 to 1023px): the canvas fills the page and a panel slides over it.
 * Phone (under 768px): one of Canvas, Code or Details at a time.
 */
type LayoutMode = 'wide' | 'drawer' | 'phone';
type PhonePane = 'canvas' | 'code' | 'details';

const DEFAULT_CODE_WIDTH = 420;
const DEFAULT_DETAILS_WIDTH = 360;
const MIN_PANEL_WIDTH = 260;
const MAX_PANEL_WIDTH = 640;
const RESIZE_STEP = 16;
const RESIZE_STEP_LARGE = 64;

/** Both side panels and the rail must leave the canvas its minimum, so each panel can take half of what is left. */
const RAIL_WIDTH = 76;
const MIN_CANVAS_WIDTH = 360;
const RESIZER_WIDTH = 8;

/**
 * The widest a panel may be in a window this wide. The window is read in an effect, never during render: the page is
 * server-rendered, and a width that depended on the window would not match the server's HTML.
 */
function clampWidth(width: number, innerWidth: number | null): number {
  const room = innerWidth === null ? MAX_PANEL_WIDTH : (innerWidth - RAIL_WIDTH - MIN_CANVAS_WIDTH - RESIZER_WIDTH * 2) / 2;
  return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, room, width)));
}

function useLayoutMode(): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>('wide');
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 1024px)');
    const medium = window.matchMedia('(min-width: 768px)');
    const update = () => setMode(wide.matches ? 'wide' : medium.matches ? 'drawer' : 'phone');
    update();
    wide.addEventListener('change', update);
    medium.addEventListener('change', update);
    return () => {
      wide.removeEventListener('change', update);
      medium.removeEventListener('change', update);
    };
  }, []);
  return mode;
}

/** A vertical handle between a panel and the canvas. Drag it, or focus it and use the arrow keys (Shift for bigger steps). */
function PanelResizer({ label, width, direction, clamp, onResize, onCommit }: { label: string; width: number; direction: 1 | -1; clamp: (width: number) => number; onResize: (width: number) => void; onCommit: (width: number) => void }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onResize(clamp(drag.current.width + direction * (event.clientX - drag.current.x)));
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    drag.current = null;
    onCommit(width);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? RESIZE_STEP_LARGE : RESIZE_STEP;
    const grow = (event.key === 'ArrowRight' && direction === 1) || (event.key === 'ArrowLeft' && direction === -1);
    const shrink = (event.key === 'ArrowRight' && direction === -1) || (event.key === 'ArrowLeft' && direction === 1);
    let next: number | null = null;
    if (grow) next = clamp(width + step);
    else if (shrink) next = clamp(width - step);
    else if (event.key === 'Home') next = MIN_PANEL_WIDTH;
    else if (event.key === 'End') next = MAX_PANEL_WIDTH;
    if (next === null) return;
    event.preventDefault();
    onResize(next);
    onCommit(next);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={MIN_PANEL_WIDTH}
      aria-valuemax={MAX_PANEL_WIDTH}
      tabIndex={0}
      title={`${label}. Drag, or use the arrow keys`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className="group relative w-2 shrink-0 cursor-col-resize touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span aria-hidden className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-ink-700 transition-colors group-hover:bg-accent group-focus-visible:bg-accent group-focus-visible:w-0.5" />
    </div>
  );
}

function PanelHeader({ children, closeLabel, onClose }: { children: ReactNode; closeLabel: string; onClose?: () => void }) {
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-ink-700 bg-ink-900 px-2">
      {children}
      {onClose && <IconButton icon={X} label={closeLabel} size="sm" onClick={onClose} />}
    </header>
  );
}

export function DiagramWorkspace({ canvasRef }: { canvasRef: RefObject<DiagramCanvasHandle | null> }) {
  const dslText = useDiagramStore((s) => s.dslText);
  const instructionMarkdown = useDiagramStore((s) => s.instructionMarkdown);
  const theme = useDiagramStore((s) => s.theme);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const layoutMode = useLayoutMode();
  const [innerWidth, setInnerWidth] = useState<number | null>(null);
  const clamp = (width: number) => clampWidth(width, innerWidth);

  const [isCodeOpen, setIsCodeOpen] = useState(true);
  // Closed until asked for: with nothing selected it is an empty column taken from the picture.
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [codeWidth, setCodeWidth] = useState(DEFAULT_CODE_WIDTH);
  const [detailsWidth, setDetailsWidth] = useState(DEFAULT_DETAILS_WIDTH);
  const [phonePane, setPhonePane] = useState<PhonePane>('canvas');
  // On a phone, moving to another pane moves focus there, so a screen reader and the keyboard follow it.
  const paneRefs = useRef<Record<PhonePane, HTMLElement | null>>({ canvas: null, code: null, details: null });
  const paneMounted = useRef(false);
  useEffect(() => {
    if (!paneMounted.current) {
      paneMounted.current = true;
      return;
    }
    paneRefs.current[phonePane]?.focus({ preventScroll: true });
  }, [phonePane]);
  const [checkOpen, setCheckOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const codeDrawer = useRef<HTMLElement>(null);
  const detailsDrawer = useRef<HTMLElement>(null);
  useDrawerFocus(layoutMode === 'drawer' && isCodeOpen, codeDrawer);
  useDrawerFocus(layoutMode === 'drawer' && isDetailsOpen, detailsDrawer);

  useEffect(() => {
    const update = () => setInnerWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    const preferences = readUiPreferences();
    if (typeof preferences.isEditorVisible === 'boolean') setIsCodeOpen(preferences.isEditorVisible);
    if (typeof preferences.isInspectorVisible === 'boolean') setIsDetailsOpen(preferences.isInspectorVisible);
    if (typeof preferences.editorPanelWidth === 'number') setCodeWidth(clampWidth(preferences.editorPanelWidth, window.innerWidth));
    if (typeof preferences.inspectorPanelWidth === 'number') setDetailsWidth(clampWidth(preferences.inspectorPanelWidth, window.innerWidth));
    return () => window.removeEventListener('resize', update);
  }, []);

  // Drawers cover the canvas, so only one of them is open at a time. A saved pair of open panels is narrowed to the details one here.
  useEffect(() => {
    if (layoutMode === 'drawer' && isCodeOpen && isDetailsOpen) setIsDetailsOpen(false);
  }, [layoutMode, isCodeOpen, isDetailsOpen]);
  const setCode = (open: boolean) => {
    setIsCodeOpen(open);
    writeUiPreference('isEditorVisible', open);
    if (layoutMode === 'drawer' && open && isDetailsOpen) setDetailsOpenState(false);
  };
  const setDetailsOpenState = (open: boolean) => {
    setIsDetailsOpen(open);
    writeUiPreference('isInspectorVisible', open);
  };
  const setDetails = (open: boolean) => {
    setDetailsOpenState(open);
    if (layoutMode === 'drawer' && open && isCodeOpen) setCode(false);
  };

  const toggleCode = () => {
    if (layoutMode === 'phone') return setPhonePane((pane) => (pane === 'code' ? 'canvas' : 'code'));
    setCode(!isCodeOpen);
  };
  const toggleDetails = () => {
    if (layoutMode === 'phone') return setPhonePane((pane) => (pane === 'details' ? 'canvas' : 'details'));
    setDetails(!isDetailsOpen);
  };

  const onFitView = useCallback(() => canvasRef.current?.fitView(), [canvasRef]);
  const onExportPng = useCallback(async () => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) return;
    await downloadPng(svg, 'diagram.png', { scale: 2, includeBackground: true });
  }, [canvasRef]);
  const onExportSvg = useCallback(() => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) return;
    downloadSvg(svg, 'diagram.svg', { includeBackground: true });
  }, [canvasRef]);
  const onCopyPng = useCallback(async () => {
    const svg = canvasRef.current?.getSvg();
    if (!svg) throw new Error('The diagram is not ready yet.');
    await copyPngToClipboard(svg, { scale: 2, includeBackground: true });
  }, [canvasRef]);
  // Kept so a pending fit is cancelled when the workspace leaves the page.
  const fitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (fitTimer.current) clearTimeout(fitTimer.current); }, []);
  const onResetLayout = useCallback(() => {
    clearOverrides();
    if (fitTimer.current) clearTimeout(fitTimer.current);
    fitTimer.current = setTimeout(() => canvasRef.current?.fitView(), 50);
  }, [clearOverrides, canvasRef]);
  const onCheckAgainstCode = () => {
    setCheckOpen(true);
    if (layoutMode === 'phone') setPhonePane('details');
    else setDetails(true);
  };

  // The palette reads this source when it opens, so the actions always match the page as it is then.
  useRegisterPaletteCommands(() =>
    diagramPaletteCommands({
      isEditorVisible: layoutMode === 'phone' ? phonePane === 'code' : isCodeOpen,
      isInspectorVisible: layoutMode === 'phone' ? phonePane === 'details' : isDetailsOpen,
      onToggleEditor: toggleCode,
      onToggleInspector: toggleDetails,
      onFitView,
      onResetLayout,
      onExportPng: () => void onExportPng(),
      onExportSvg,
      onCopyPng: () => void onCopyPng(),
    }),
  );

  const onCloseCode = () => setCode(false);
  const onCloseDetails = () => setDetails(false);

  const canvasSection = (className: string) => (
    <section className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden ${className}`} aria-label="Diagram">
      <LayerNavigator />
      <div className="relative min-h-0 flex-1">
        <DiagramCanvas ref={canvasRef} />
      </div>
    </section>
  );

  const codePanel = (onClose?: () => void) => (
    <>
      <PanelHeader closeLabel="Hide code panel" onClose={onClose}>
        <ExampleLoader />
      </PanelHeader>
      <div className="min-h-0 flex-1">
        <MonacoPanel />
      </div>
    </>
  );

  const detailsPanel = (onClose?: () => void) => (
    <>
      <PanelHeader closeLabel="Hide details panel" onClose={onClose}>
        <h2 className="min-w-0 flex-1 truncate px-1 text-[15px] font-semibold text-ink-100">Details</h2>
      </PanelHeader>
      <div className="min-h-0 flex-1">
        <InspectorWorkspacePanel checkOpen={checkOpen} onCheckOpenChange={setCheckOpen} />
      </div>
    </>
  );

  // The stored width is a wish; what is drawn always fits the window as it is now.
  const shownCodeWidth = clamp(codeWidth);
  const shownDetailsWidth = clamp(detailsWidth);

  let body: ReactNode;
  if (layoutMode === 'wide') {
    body = (
      <div className="flex min-h-0 flex-1">
        {isCodeOpen && (
          <>
            <aside aria-label="Code" style={{ width: shownCodeWidth }} className="flex min-h-0 shrink-0 flex-col border-r border-ink-700 bg-ink-900">
              {codePanel(onCloseCode)}
            </aside>
            <PanelResizer label="Resize code panel" width={shownCodeWidth} direction={1} clamp={clamp} onResize={setCodeWidth} onCommit={(w) => writeUiPreference('editorPanelWidth', w)} />
          </>
        )}
        {canvasSection('flex min-w-0 flex-1')}
        {isDetailsOpen && (
          <>
            <PanelResizer label="Resize details panel" width={shownDetailsWidth} direction={-1} clamp={clamp} onResize={setDetailsWidth} onCommit={(w) => writeUiPreference('inspectorPanelWidth', w)} />
            <aside aria-label="Details" style={{ width: shownDetailsWidth }} className="flex min-h-0 shrink-0 flex-col border-l border-ink-700 bg-ink-900">
              {detailsPanel(onCloseDetails)}
            </aside>
          </>
        )}
      </div>
    );
  } else if (layoutMode === 'drawer') {
    const dismissOnEscape = (close: () => void) => (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') close();
    };
    body = (
      <div className="relative flex min-h-0 flex-1">
        {canvasSection('flex flex-1')}
        {isCodeOpen && (
          <aside ref={codeDrawer} tabIndex={-1} aria-label="Code" onKeyDown={dismissOnEscape(onCloseCode)} className="focus:outline-none absolute inset-y-0 left-0 z-30 flex w-[min(420px,calc(100%-48px))] flex-col border-r border-ink-700 bg-ink-900 shadow-2xl">
            {codePanel(onCloseCode)}
          </aside>
        )}
        {isDetailsOpen && (
          <aside ref={detailsDrawer} tabIndex={-1} aria-label="Details" onKeyDown={dismissOnEscape(onCloseDetails)} className="focus:outline-none absolute inset-y-0 right-0 z-30 flex w-[min(380px,calc(100%-48px))] flex-col border-l border-ink-700 bg-ink-900 shadow-2xl">
            {detailsPanel(onCloseDetails)}
          </aside>
        )}
      </div>
    );
  } else {
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 border-b border-ink-700 bg-ink-900 p-2">
          <Segmented<PhonePane>
            as="radio"
            label="Diagram pane"
            value={phonePane}
            onChange={setPhonePane}
            className="w-full"
            options={[
              { id: 'canvas', label: 'Canvas', icon: Network },
              { id: 'code', label: 'Code', icon: Code2 },
              { id: 'details', label: 'Details', icon: SlidersHorizontal },
            ]}
          />
        </div>
        {/* All three stay mounted, so the canvas keeps its view and Monaco keeps its place when the pane changes. */}
        <div ref={(el) => { paneRefs.current.canvas = el; }} tabIndex={-1} className={`min-h-0 flex-1 flex-col focus:outline-none ${phonePane === 'canvas' ? 'flex' : 'hidden'}`}>{canvasSection('flex flex-1 flex-col')}</div>
        <aside ref={(el) => { paneRefs.current.code = el; }} tabIndex={-1} aria-label="Code" className={`min-h-0 flex-1 flex-col bg-ink-900 focus:outline-none ${phonePane === 'code' ? 'flex' : 'hidden'}`}>
          {codePanel()}
        </aside>
        <aside ref={(el) => { paneRefs.current.details = el; }} tabIndex={-1} aria-label="Details" className={`min-h-0 flex-1 flex-col bg-ink-900 focus:outline-none ${phonePane === 'details' ? 'flex' : 'hidden'}`}>
          {detailsPanel()}
        </aside>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ink-850">
      <TopBar
        showPanelSwitches={layoutMode !== 'phone'}
        isCodeOpen={isCodeOpen}
        isInspectorOpen={isDetailsOpen}
        onToggleCode={toggleCode}
        onToggleInspector={toggleDetails}
        onCopyPng={onCopyPng}
        onExportPng={() => void onExportPng()}
        onExportSvg={onExportSvg}
        onOpenExport={() => setExportOpen(true)}
        onResetLayout={onResetLayout}
        onCheckAgainstCode={onCheckAgainstCode}
      />
      {body}
      <ExportDialog
        diagramRef={canvasRef}
        dslText={dslText}
        instructionMarkdown={instructionMarkdown}
        onClose={() => setExportOpen(false)}
        open={exportOpen}
        theme={theme}
      />
    </div>
  );
}
