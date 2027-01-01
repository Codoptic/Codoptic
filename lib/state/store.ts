'use client';

import { create } from 'zustand';
import { temporal } from 'zundo';
import type { Diagram, Point } from '../ir/types';
import type { LayoutResult, LayoutRect } from '../layout/elk';
import type { LayoutStrategy } from '../layout/strategies';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import type { ProviderId } from '../agent/providers/types';
import { readUiPreference, readUiPreferences, systemTheme, writeUiPreference } from './uiPreferences';
import { saveDraft, deleteDraft, loadDraft, writeDraftShadow } from '../cache/draftCache';
import {
  type DiagramSource,
  type StoredProject,
  type MultiLayerOutput,
  type LayerDiagram,
  addStoredProject,
  readStoredProjects,
  removeStoredProject,
  writeStoredProjects,
  writeStoredProjectsSoon,
  applyProjectDsl,
  getMultiLayerDsl,
  renameStoredProject,
  readActiveProjectId,
  writeActiveProjectId,
  writeStoredProjectsDurable,
  getProjectsUpdatedAt,
} from './projectStorage';

// Re-export so all existing imports from this module continue to work.
export type { LayerDiagram, MultiLayerOutput } from './projectStorage';

// ---------------------------------------------------------------------------
// IndexedDB draft autosave
// ---------------------------------------------------------------------------
// Motivation vs Logic: autosave must survive a fast refresh, so we capture the
// current editor snapshot immediately and coalesce writes in a microtask queue
// instead of waiting for an arbitrary debounce window.
//
// _getState is populated the moment the Zustand creator runs (before any
// action can be dispatched), so the snapshot helper can always read the latest
// store values without reaching through the store export itself.
// ---------------------------------------------------------------------------
type DraftSnapshot = {
  key: string;
  dslText: string;
  overrides: Overrides;
  activeProjectId: string | null;
  generatedProjects: StoredProject[];
  multiLayer: MultiLayerOutput | null;
  activeLayer: string;
  instructionMarkdown: string;
  viewport: Viewport;
  updatedAt?: number;
};

let _pendingDraftSnapshot: DraftSnapshot | null = null;
let _draftSaveScheduled = false;
let _draftSaveInFlight: Promise<void> | null = null;
let _getState: (() => State) | null = null;

function snapshotDraft(state: State): DraftSnapshot {
  return {
    key: state.activeProjectId ?? 'scratch',
    dslText: state.dslText,
    overrides: state.overrides,
    activeProjectId: state.activeProjectId,
    generatedProjects: state.generatedProjects,
    multiLayer: state.multiLayer,
    activeLayer: state.activeLayer,
    instructionMarkdown: state.instructionMarkdown,
    viewport: state.viewport,
  };
}

async function drainDraftSaveQueue(): Promise<void> {
  if (_draftSaveInFlight) return _draftSaveInFlight;

  _draftSaveInFlight = (async () => {
    while (_pendingDraftSnapshot) {
      const snapshot = _pendingDraftSnapshot;
      _pendingDraftSnapshot = null;
      try {
        await saveDraft(snapshot);
        // A later save that works clears the warning.
        if (useDiagramStore.getState().draftSaveFailed) useDiagramStore.setState({ draftSaveFailed: false });
      } catch (err) {
        // Root Cause vs Logic: refreshes were outrunning the old debounce window, so we now persist the latest snapshot immediately and keep going even if one IndexedDB write fails.
        console.warn('[DraftCache] Failed to save draft:', err);
        // The person must see this too: the toolbar shows "Not saved" until a save works again.
        useDiagramStore.setState({ draftSaveFailed: true });
      }
    }
  })().finally(() => {
    _draftSaveInFlight = null;
  });

  return _draftSaveInFlight;
}

// Typing does not rewrite the stored preference on every key: the latest text is written after a short pause, and when the page hides.
const DSL_PREFERENCE_DELAY_MS = 300;
let _dslPreferenceTimer: ReturnType<typeof setTimeout> | null = null;
let _dslPreferencePending: string | null = null;

function flushDslPreference(): void {
  if (_dslPreferenceTimer) clearTimeout(_dslPreferenceTimer);
  _dslPreferenceTimer = null;
  if (_dslPreferencePending === null) return;
  writeUiPreference('dslText', _dslPreferencePending);
  _dslPreferencePending = null;
}

function queueDslPreference(text: string): void {
  _dslPreferencePending = text;
  if (_dslPreferenceTimer) clearTimeout(_dslPreferenceTimer);
  _dslPreferenceTimer = setTimeout(flushDslPreference, DSL_PREFERENCE_DELAY_MS);
}

/** A whole-text change (opening, restoring, layers) is written at once, so an older typed text cannot land after it. */
function writeDslNow(text: string): void {
  _dslPreferencePending = null;
  if (_dslPreferenceTimer) clearTimeout(_dslPreferenceTimer);
  _dslPreferenceTimer = null;
  writeUiPreference('dslText', text);
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flushDslPreference);

function scheduleDraftSave(): void {
  if (typeof window === 'undefined' || !_getState) return;
  _pendingDraftSnapshot = snapshotDraft(_getState());
  writeDraftShadow(_pendingDraftSnapshot);
  if (_draftSaveScheduled) return;
  _draftSaveScheduled = true;
  queueMicrotask(() => {
    _draftSaveScheduled = false;
    void drainDraftSaveQueue();
  });
}

export async function flushDraftSave(): Promise<void> {
  if (typeof window === 'undefined' || !_getState) return;
  _pendingDraftSnapshot = snapshotDraft(_getState());
  writeDraftShadow(_pendingDraftSnapshot);
  // Root Cause vs Logic: a manual save shortcut should not stop after the
  // currently running IndexedDB transaction if another change lands during the
  // same refresh/save window, so we keep draining until the queue is empty.
  while (true) {
    await drainDraftSaveQueue();
    if (!_pendingDraftSnapshot) return;
  }
}

export type Mode = 'editor' | 'code-space' | 'agent' | 'multi-layer' | 'custom-prompt' | 'runs' | 'tic' | 'design' | 'costudio' | 'analytics' | 'settings' | 'plugins';
export type ThemeMode = 'dark' | 'light';

export type SelectionKind = 'node' | 'group' | 'edge' | null;

export interface Selection {
  id: string | null;
  kind: SelectionKind;
}

export interface Overrides {
  nodes: Record<string, Partial<LayoutRect>>;
  groups: Record<string, Partial<LayoutRect>>;
  edges: Record<string, { bends: Point[] }>;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

/** What was typed for each provider since the page opened. In memory only: a key is never written to the browser's storage. */
const typedFor = new Map<ProviderId, Partial<ProviderConfig>>();

export interface ProviderConfig {
  provider: ProviderId;
  model: string;
  apiKey: string;
  customModel?: string;
  endpoint?: string;
  // Local model fields — only used when provider === 'local'
  localBaseUrl?: string;       // e.g. "http://localhost:11434/v1"
  localModelName?: string;     // e.g. "llama3.2"
  localApiKey?: string;        // optional; e.g. "ollama" or blank
  localContextWindow?: number; // unset: what the server reports, or an automatic size for Ollama
  localTemperature?: number;   // unset: the server's own default
  localThinking?: boolean;     // unset: the model's own behaviour
}

/** Last "Check key" or connection test for one provider. Held in memory only, never written to storage. */
export interface ProviderCheck {
  ok: boolean;
  error?: string;
  checkedAt: number;
}

/** Whether the saved model choice has been read, so a choice made since is never overwritten by it. */
let providerLoaded = false;

const DEFAULT_PROVIDER: ProviderConfig = {
  provider: 'freerouter',
  model: getProviderDefaultModel('freerouter'),
  apiKey: '',
};

interface State {
  mode: Mode;
  theme: ThemeMode;
  dslText: string;
  diagram: Diagram | null;
  layoutResult: LayoutResult | null;
  layoutStrategy: LayoutStrategy;
  overrides: Overrides;
  selection: Selection;
  viewport: Viewport;
  provider: ProviderConfig;
  diagramType: 'architecture' | 'sequence' | 'class' | 'data-flow' | 'deployment';
  focusPrompt: string;
  instructionMarkdown: string;

  // Agent mode
  agentSessionId: string | null;
  agentRunning: boolean;
  agentStage: string | null;
  agentLog: Array<{ ts: number; stage: string; message: string; level: 'info' | 'warn' | 'error' }>;

  // Multi-Layer mode
  multiLayer: MultiLayerOutput | null;
  activeLayer: string; // 'overview' or one of layers[*].name

  // Quick Mode: skip per-file LLM summarization in agent pipelines. Default off.
  quickMode: boolean;

  // MAX Mode: remove the default relevance cap so analysis can consider every scanned file.
  maxMode: boolean;

  // Instruction Mode: generate a Markdown implementation guide alongside the diagram.
  instructionMode: boolean;

  // Project tabs — user-generated projects saved to IndexedDB + localStorage cache
  generatedProjects: StoredProject[];
  activeProjectId: string | null;
  /** Newest local mutation; hydration must not apply older drafts over this. */
  stateUpdatedAt: number;

  // Multi-select: additional selected items beyond the primary `selection`.
  // Each entry mirrors the same { id, kind } shape so the canvas and scene
  // builder can treat them uniformly with the primary selection.
  multiSelection: { id: string; kind: 'node' | 'group' | 'edge' }[];

  /**
   * Apply a persisted draft (DSL + overrides) loaded from IndexedDB on page
   * start.  Deliberately bypasses localStorage writes and the draft-save
   * debounce so we don't immediately re-write what we just read.
   */
  applyDraft: (draft: DraftSnapshot) => void;
  /**
   * Toggle one item in the multi-selection.  If the item is already present
   * it is removed; otherwise it is added.  The primary `selection` is left
   * unchanged so the inspector keeps showing the last explicitly-clicked item.
   */
  toggleMultiSelectItem: (item: { id: string; kind: 'node' | 'group' | 'edge' }) => void;
  /** Remove all items from the multi-selection (keeps the primary selection). */
  clearMultiSelection: () => void;
  setMode: (mode: Mode) => void;
  setTheme: (theme: ThemeMode) => void;
  setDsl: (text: string) => void;
  /** Whether each box on the canvas shows its source state (linked, moved, removed, no source). */
  evidenceVisible: boolean;
  setEvidenceVisible: (visible: boolean) => void;
  setDiagram: (diagram: Diagram | null) => void;
  setLayoutResult: (result: LayoutResult | null) => void;
  setStrategy: (strategy: LayoutStrategy) => void;
  setOverride: <K extends keyof Overrides>(
    scope: K,
    id: string,
    value: Overrides[K][string],
  ) => void;
  clearOverrides: () => void;
  setSelection: (sel: Selection) => void;
  setViewport: (v: Viewport) => void;
  setProvider: (cfg: Partial<ProviderConfig>) => void;
  providerChecks: Partial<Record<ProviderId, ProviderCheck>>;
  setProviderCheck: (id: ProviderId, check: ProviderCheck) => void;
  setDiagramType: (t: State['diagramType']) => void;
  setFocusPrompt: (s: string) => void;
  setInstructionMarkdown: (markdown: string) => void;
  hydrateUiPreferences: () => void;
  /**
   * Loads the saved model choice, once, on any page. The other preferences belong to Code and Diagrams and load there; without
   * this, a page opened directly (Codesign, Costudio, a research report) ran on the default model, whatever was picked.
   */
  hydrateProvider: () => void;
  /** The provider to start with when the person has chosen none (firstProvider.ts). */
  startWithProvider: (id: ProviderId) => void;
  startAgent: (sessionId: string) => void;
  pushAgentLog: (entry: Omit<State['agentLog'][number], 'ts'>) => void;
  setAgentStage: (stage: string | null) => void;
  stopAgent: () => void;
  setMultiLayer: (output: MultiLayerOutput | null) => void;
  setActiveLayer: (name: string) => void;
  /** A note about the last Split Layer, e.g. how many arrows between parts were not drawn. Null when there is none. */
  splitNotice: string | null;
  /** True while the last draft autosave failed in this browser. Cleared by the next save that works. */
  draftSaveFailed: boolean;
  setSplitNotice: (notice: string | null) => void;
  setQuickMode: (enabled: boolean) => void;
  setMaxMode: (enabled: boolean) => void;
  setInstructionMode: (enabled: boolean) => void;
  addSubLayers: (subLayers: LayerDiagram[]) => void;
  removeLayer: (name: string) => void;
  addGeneratedProject: (
    name: string,
    dsl: string,
    multiLayer?: MultiLayerOutput,
    instructionMarkdown?: string,
    source?: DiagramSource,
  ) => Promise<string>;
  openProject: (project: {
    id: string;
    dsl: string;
    multiLayer?: MultiLayerOutput | null;
    instructionMarkdown?: string;
  }) => void;
  removeGeneratedProject: (id: string) => void;
  setActiveProjectId: (id: string | null) => void;
  renameGeneratedProject: (id: string, name: string) => void;
  reorderGeneratedProjects: (projects: StoredProject[]) => void;
}

/*
 * Undo history belongs to one document: a project and the layer of it that is open. It used to run across them, so an undo
 * after a switch put the last project's text into the open one, and the next save kept it there.
 */
const TYPING_PAUSE_MS = 700;
let historyKey: string | undefined;
let historySettling = false;
let lastTextStepAt = 0;
/** A drag sets the position on every pointer move; between these two calls only the first change is a step. */
let gesture: 'none' | 'open' | 'recorded' = 'none';
export function beginHistoryGesture(): void {
  gesture = 'open';
}
export function endHistoryGesture(): void {
  gesture = 'none';
}

function documentKey(): string {
  const state = _getState?.();
  return `${state?.activeProjectId ?? ''}\u0000${state?.activeLayer ?? ''}`;
}

/** Forgets the steps so far. A switch sets the document and then its text in one go, so nothing is recorded until it is over. */
function startHistory(): void {
  historyKey = documentKey();
  lastTextStepAt = 0;
  useDiagramStore.temporal.getState().clear();
  if (historySettling) return;
  historySettling = true;
  setTimeout(() => { historySettling = false; }, 0);
}

/** Undoes or redoes one step, and saves the result as an edit is saved: the project's copy used to keep the undone text. */
export function stepHistory(direction: 'undo' | 'redo'): void {
  const history = useDiagramStore.temporal.getState();
  history[direction]();
  history.pause();
  try {
    const state = useDiagramStore.getState();
    state.setDsl(state.dslText);
  } finally {
    history.resume();
  }
  lastTextStepAt = 0;
}

const EVIDENCE_KEY = 'codoptic:evidence-visible';

/** Shown unless the person has turned it off from the Project menu. */
function readEvidenceVisible(): boolean {
  try {
    return typeof window === 'undefined' || window.localStorage.getItem(EVIDENCE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function writeEvidenceVisible(visible: boolean): void {
  try {
    window.localStorage.setItem(EVIDENCE_KEY, visible ? 'on' : 'off');
  } catch {
    // Private mode can refuse storage; the choice then lasts for this page only.
  }
}

export const useDiagramStore = create<State>()(
  temporal(
    (set, get) => {
      // Capture Zustand's getter so the draft-save helper can always read the
      // latest state without holding a reference to the store export itself.
      _getState = get;
      return {
      mode: 'editor',
      splitNotice: null,
      draftSaveFailed: false,
      theme: 'dark',
      evidenceVisible: readEvidenceVisible(),
      setEvidenceVisible: (visible) => {
        writeEvidenceVisible(visible);
        set({ evidenceVisible: visible });
      },
      dslText: '',
      diagram: null,
      layoutResult: null,
      layoutStrategy: 'auto',
      overrides: { nodes: {}, groups: {}, edges: {} },
      selection: { id: null, kind: null },
      viewport: { x: 0, y: 0, scale: 1 },
      provider: DEFAULT_PROVIDER,
      providerChecks: {},
      diagramType: 'architecture',
      focusPrompt: '',
      instructionMarkdown: '',
      agentSessionId: null,
      agentRunning: false,
      agentStage: null,
      agentLog: [],
      multiLayer: null,
      activeLayer: 'overview',
      quickMode: false,
      maxMode: false,
      instructionMode: false,
      generatedProjects: [],
      activeProjectId: null,
      stateUpdatedAt: 0,
      multiSelection: [],
      applyDraft: (draft) => {
        // Root Cause vs Logic: remount hydration used to overwrite a just-generated
        // project with an older IndexedDB draft. Only apply when the draft is newer.
        set((state) => {
          const draftAt = draft.updatedAt ?? 0;
          if (state.stateUpdatedAt > 0 && draftAt > 0 && draftAt <= state.stateUpdatedAt) {
            return {};
          }
          const hasProjectState =
            draft.activeProjectId !== null && draft.generatedProjects.length > 0;

          const nextUpdatedAt = Math.max(state.stateUpdatedAt, draftAt);

          if (!hasProjectState) {
            return {
              dslText: draft.dslText,
              overrides: draft.overrides,
              viewport: draft.viewport,
              stateUpdatedAt: nextUpdatedAt,
            };
          }

          const activeProject =
            draft.generatedProjects.find((project) => project.id === draft.activeProjectId) ?? null;
          const multiLayer = activeProject?.multiLayer ?? draft.multiLayer;
          const restoredActiveLayer =
            multiLayer && getMultiLayerDsl(multiLayer, draft.activeLayer) !== undefined
              ? draft.activeLayer
              : 'overview';
          const updatedProject =
            activeProject && multiLayer
              ? applyProjectDsl(activeProject, draft.dslText, restoredActiveLayer)
              : activeProject
                ? { ...activeProject, dsl: draft.dslText }
                : null;

          return {
            dslText: draft.dslText,
            overrides: draft.overrides,
            viewport: draft.viewport,
            generatedProjects: updatedProject
              ? draft.generatedProjects.map((project) =>
                  project.id === draft.activeProjectId ? updatedProject : project,
                )
              : draft.generatedProjects,
            activeProjectId: draft.activeProjectId,
            multiLayer: updatedProject?.multiLayer ?? multiLayer,
            activeLayer: restoredActiveLayer,
            instructionMarkdown: draft.instructionMarkdown,
            stateUpdatedAt: nextUpdatedAt,
          };
        });
        startHistory();
      },
      toggleMultiSelectItem: (item) =>
        set((state) => {
          const exists = state.multiSelection.some((i) => i.id === item.id);
          return {
            multiSelection: exists
              ? state.multiSelection.filter((i) => i.id !== item.id)
              : [...state.multiSelection, item],
          };
        }),
      clearMultiSelection: () => set({ multiSelection: [] }),
      setMode: (mode) => {
        writeUiPreference('mode', mode);
        set({ mode });
      },
      setTheme: (theme) => {
        writeUiPreference('theme', theme);
        set({ theme });
      },
      setDsl: (text) => {
        queueDslPreference(text);
        set((state) => {
          const now = Date.now();
          if (state.activeProjectId) {
            let multiLayer = state.multiLayer;
            let didUpdateProject = false;
            // Motivation vs Logic: DSL edits are autosaved through one project-shaping path so the root project DSL and any active multi-layer tab stay in sync across tab switches and browser reloads.
            const generatedProjects = state.generatedProjects.map((project) => {
              if (project.id !== state.activeProjectId) return project;
              didUpdateProject = true;
              const updatedProject = applyProjectDsl(project, text, state.activeLayer);
              multiLayer = updatedProject.multiLayer ?? null;
              return updatedProject;
            });
            if (didUpdateProject) writeStoredProjectsSoon(generatedProjects);
            return {
              dslText: text,
              generatedProjects,
              multiLayer,
              stateUpdatedAt: now,
            };
          }
          return { dslText: text, stateUpdatedAt: now };
        });
        // Root Cause vs Logic: a fast refresh can beat the final Monaco change
        // event, so we queue the post-update snapshot immediately instead of
        // waiting on a long debounce window.
        scheduleDraftSave();
      },
      setDiagram: (diagram) => set({ diagram }),
      setLayoutResult: (result) => set({ layoutResult: result }),
      setStrategy: (strategy) => {
        writeUiPreference('layoutStrategy', strategy);
        set({ layoutStrategy: strategy });
      },
      setOverride: (scope, id, value) => {
        set((state) => ({
          overrides: {
            ...state.overrides,
            [scope]: { ...state.overrides[scope], [id]: value },
          },
        }));
        scheduleDraftSave(); // Persist drag-override positions to IndexedDB
      },
      clearOverrides: () => {
        set({ overrides: { nodes: {}, groups: {}, edges: {} } });
        scheduleDraftSave(); // Write empty overrides so the cleared state is persisted
      },
      setSelection: (sel) => set({ selection: sel }),
      setViewport: (v) => set({ viewport: v }),
      setProvider: (cfg) =>
        set((state) => {
          providerLoaded = true;
          const before = state.provider;
          const moved = cfg.provider !== undefined && cfg.provider !== before.provider;
          if (moved) typedFor.set(before.provider, { apiKey: before.apiKey, endpoint: before.endpoint, customModel: before.customModel });
          // A key, address or model name typed for one provider is never sent to another. It comes back with its own provider.
          const own = moved ? { apiKey: '', endpoint: undefined, customModel: undefined, ...typedFor.get(cfg.provider!) } : {};
          const provider = { ...before, ...own, ...cfg };
          writeUiPreference('provider', {
            provider: provider.provider,
            model: provider.model,
            customModel: provider.customModel,
            endpoint: provider.endpoint,
            localBaseUrl: provider.localBaseUrl,
            localModelName: provider.localModelName,
            localContextWindow: provider.localContextWindow,
            localTemperature: provider.localTemperature,
            localThinking: provider.localThinking,
          });
          // A check is about one key, address and model. After any of them changes it says nothing.
          const same = (['model', 'customModel', 'apiKey', 'endpoint', 'localBaseUrl', 'localModelName'] as const).every((field) => provider[field] === state.provider[field]);
          if (same || provider.provider !== state.provider.provider) return { provider };
          return { provider, providerChecks: { ...state.providerChecks, [provider.provider]: undefined } };
        }),
      setProviderCheck: (id, check) =>
        set((state) => ({ providerChecks: { ...state.providerChecks, [id]: check } })),
      setDiagramType: (t) => {
        writeUiPreference('diagramType', t);
        set({ diagramType: t });
      },
      setFocusPrompt: (s) => {
        writeUiPreference('focusPrompt', s);
        set({ focusPrompt: s });
      },
      hydrateProvider: () => {
        if (providerLoaded) return;
        providerLoaded = true;
        const saved = readUiPreference('provider');
        if (saved) set((state) => ({ provider: { ...state.provider, ...saved, apiKey: state.provider.apiKey } }));
      },
      startWithProvider: (id) => {
        // Only for somebody who has chosen nothing yet, and never saved: a key added later brings the ordinary start back.
        if (readUiPreference('provider')) return;
        set((state) => (state.provider === DEFAULT_PROVIDER && id !== DEFAULT_PROVIDER.provider ? { provider: { provider: id, model: getProviderDefaultModel(id), apiKey: '' } } : {}));
      },
      hydrateUiPreferences: () => {
        providerLoaded = true;
        const preferences = readUiPreferences();
        const generatedProjects = readStoredProjects();
        const activeProjectId = readActiveProjectId();
        const activeProject = generatedProjects.find((p) => p.id === activeProjectId);
        const restoredMultiLayer = activeProject?.multiLayer ?? null;
        const preferredActiveLayer = preferences.activeLayer ?? 'overview';
        const restoredActiveLayer =
          restoredMultiLayer &&
          getMultiLayerDsl(restoredMultiLayer, preferredActiveLayer) !== undefined
            ? preferredActiveLayer
            : 'overview';
        const restoredDsl = activeProject
          ? restoredMultiLayer
            ? (getMultiLayerDsl(restoredMultiLayer, restoredActiveLayer) ?? activeProject.dsl)
            : activeProject.dsl
          : preferences.dslText;
        const restoredInstructionMarkdown =
          activeProject?.instructionMarkdown ?? preferences.instructionMarkdown ?? '';
        // Root Cause vs Logic: the active project tab and the editor text were restored from different localStorage keys, so a generated repo tab could show stale scratch text like "/" and render no diagram. Prefer the active project's saved DSL whenever that project still exists.
        set((state) => ({
          generatedProjects,
          activeProjectId,
          multiLayer: restoredMultiLayer,
          activeLayer: restoredActiveLayer,
          ...(preferences.mode ? { mode: preferences.mode } : {}),
          // Until the person picks a theme, it follows the system setting.
          theme: preferences.theme ?? systemTheme(),
          ...(preferences.layoutStrategy ? { layoutStrategy: preferences.layoutStrategy } : {}),
          ...(preferences.diagramType ? { diagramType: preferences.diagramType } : {}),
          ...(preferences.focusPrompt !== undefined
            ? { focusPrompt: preferences.focusPrompt }
            : {}),
          instructionMarkdown: restoredInstructionMarkdown,
          ...(restoredDsl !== undefined ? { dslText: restoredDsl } : {}),
          ...(preferences.quickMode !== undefined ? { quickMode: preferences.quickMode } : {}),
          ...(preferences.maxMode !== undefined ? { maxMode: preferences.maxMode } : {}),
          ...(preferences.instructionMode !== undefined
            ? { instructionMode: preferences.instructionMode }
            : {}),
          ...(preferences.provider
            ? {
                provider: {
                  ...state.provider,
                  ...preferences.provider,
                  apiKey: state.provider.apiKey,
                },
              }
            : {}),
          stateUpdatedAt: Math.max(state.stateUpdatedAt, getProjectsUpdatedAt()),
        }));
      },
      startAgent: (sessionId) =>
        set({ agentSessionId: sessionId, agentRunning: true, agentLog: [], agentStage: null }),
      pushAgentLog: (entry) =>
        set((state) => ({ agentLog: [...state.agentLog.slice(-499), { ts: Date.now(), ...entry }] })),
      setAgentStage: (stage) => set({ agentStage: stage }),
      stopAgent: () => set({ agentRunning: false, agentSessionId: null }),
      setMultiLayer: (output) =>
        set({ multiLayer: output, activeLayer: output ? 'overview' : 'overview' }),
      setInstructionMarkdown: (markdown) => {
        writeUiPreference('instructionMarkdown', markdown);
        set({ instructionMarkdown: markdown });
      },
      setActiveLayer: (name) => {
        writeUiPreference('activeLayer', name);
        set({ activeLayer: name });
      },
      setSplitNotice: (notice) => set({ splitNotice: notice }),
      addSubLayers: (subLayers) =>
        set((state) => {
          const now = Date.now();
          // Merge into existing multiLayer or bootstrap a new one whose overview
          // is the current DSL text.
          const updatedMultiLayer: MultiLayerOutput = state.multiLayer
            ? {
                ...state.multiLayer,
                layers: [...state.multiLayer.layers, ...subLayers],
              }
            : {
                overview: {
                  name: 'Overview',
                  description: 'Full diagram before splitting',
                  dsl: state.dslText,
                },
                layers: subLayers,
                generatedAt: now,
              };

          // Persist to localStorage if there is an active project tab
          let generatedProjects = state.generatedProjects;
          if (state.activeProjectId) {
            generatedProjects = state.generatedProjects.map((p) =>
              p.id === state.activeProjectId ? { ...p, multiLayer: updatedMultiLayer } : p,
            );
            writeStoredProjects(generatedProjects);
          }

          return { multiLayer: updatedMultiLayer, generatedProjects };
        }),
      removeLayer: (name) =>
        set((state) => {
          if (!state.multiLayer) return {};
          const wasActive = state.activeLayer === name;
          const updatedLayers = state.multiLayer.layers.filter((l) => l.name !== name);
          const updatedMultiLayer: MultiLayerOutput = {
            ...state.multiLayer,
            layers: updatedLayers,
          };

          // When the removed layer was active, fall back to the overview
          const newDslText = wasActive ? state.multiLayer.overview.dsl : state.dslText;
          if (wasActive) {
            writeUiPreference('activeLayer', 'overview');
            writeDslNow(newDslText);
          }

          // Persist to localStorage if there is an active project tab
          let generatedProjects = state.generatedProjects;
          if (state.activeProjectId) {
            generatedProjects = state.generatedProjects.map((p) =>
              p.id === state.activeProjectId
                ? { ...p, multiLayer: updatedMultiLayer, ...(wasActive ? { dsl: newDslText } : {}) }
                : p,
            );
            writeStoredProjects(generatedProjects);
          }

          return {
            multiLayer: updatedMultiLayer,
            generatedProjects,
            ...(wasActive ? { activeLayer: 'overview', dslText: newDslText } : {}),
          };
        }),
      setQuickMode: (enabled) => {
        writeUiPreference('quickMode', enabled);
        set({ quickMode: enabled });
      },
      setMaxMode: (enabled) => {
        writeUiPreference('maxMode', enabled);
        set({ maxMode: enabled });
      },
      setInstructionMode: (enabled) => {
        writeUiPreference('instructionMode', enabled);
        set({ instructionMode: enabled });
      },
      addGeneratedProject: async (name, dsl, multiLayer?, instructionMarkdown?, source?) => {
        const project = addStoredProject(name, dsl, multiLayer, instructionMarkdown, source);
        writeActiveProjectId(project.id);
        writeDslNow(dsl);
        writeUiPreference('activeLayer', 'overview');
        writeUiPreference('instructionMarkdown', instructionMarkdown ?? '');
        const now = Date.now();
        set((state) => ({
          dslText: dsl,
          generatedProjects: [project, ...state.generatedProjects],
          activeProjectId: project.id,
          instructionMarkdown: instructionMarkdown ?? '',
          multiLayer: multiLayer ?? null,
          activeLayer: 'overview',
          overrides: { nodes: {}, groups: {}, edges: {} },
          stateUpdatedAt: now,
        }));
        scheduleDraftSave();
        await writeStoredProjectsDurable(get().generatedProjects);
        await flushDraftSave();
        return project.id;
      },
      openProject: (project) => {
        writeDslNow(project.dsl);
        writeUiPreference('instructionMarkdown', project.instructionMarkdown ?? '');
        writeActiveProjectId(project.id);
        // Start with clean overrides so the canonical layout is shown immediately,
        // then async-restore any saved drag positions for this project from IndexedDB.
        set({
          dslText: project.dsl,
          activeProjectId: project.id,
          multiLayer: project.multiLayer ?? null,
          instructionMarkdown: project.instructionMarkdown ?? '',
          activeLayer: 'overview',
          overrides: { nodes: {}, groups: {}, edges: {} },
        });
        // Async: restore any persisted override positions for this project.
        loadDraft(project.id).then((draft) => {
          if (!draft) return;
          // Guard: only apply if the user hasn't already switched to a different project.
          const now = get();
          if (now.activeProjectId !== project.id) return;
          // Only the positions: the project's own text is the newer. Asked by date, an edit in another project made this
          // one's saved positions look old, and they were dropped.
          const untouched = now.dslText === project.dsl && !Object.values(now.overrides).some((moved) => Object.keys(moved).length > 0);
          if (untouched && draft.dslText === project.dsl) set({ overrides: draft.overrides });
        }).catch(() => { /* ignore — draft restoration is best-effort */ });
      },
      removeGeneratedProject: (id) => {
        removeStoredProject(id);
        deleteDraft(id); // Clean up persisted draft so stale overrides can't resurface
        set((state) => {
          const generatedProjects = state.generatedProjects.filter((p) => p.id !== id);
          const activeProjectId = state.activeProjectId === id ? null : state.activeProjectId;
          if (state.activeProjectId === id) writeActiveProjectId(null);
          return { generatedProjects, activeProjectId };
        });
      },
      setActiveProjectId: (id) => {
        writeActiveProjectId(id);
        set({ activeProjectId: id });
      },
      renameGeneratedProject: (id, name) => {
        renameStoredProject(id, name);
        set((state) => ({
          generatedProjects: state.generatedProjects.map((p) => (p.id === id ? { ...p, name } : p)),
        }));
      },
      reorderGeneratedProjects: (projects) => {
        writeStoredProjects(projects);
        set({ generatedProjects: projects });
      },
      };
    },
    {
      partialize: (state) => ({ dslText: state.dslText, overrides: state.overrides }),
      limit: 100,
      // Selecting, panning and compiling also set state; only a change to the diagram is a step.
      equality: (past, current) => past.dslText === current.dslText && past.overrides === current.overrides,
      handleSet: (handle) => (past, replace, current, delta) => {
        // The library declares this with setState's type, which has fewer arguments than it is called with.
        const record = handle as unknown as (...step: unknown[]) => void;
        if (historySettling || gesture === 'recorded') return;
        if (gesture === 'open') gesture = 'recorded';
        // Typing is one step per pause, not one per letter.
        const before = past as { dslText: string; overrides: Overrides };
        const now = Date.now();
        const sameBurst = before.overrides === current.overrides && now - lastTextStepAt < TYPING_PAUSE_MS;
        lastTextStepAt = before.overrides === current.overrides ? now : 0;
        if (!sameBurst) record(past, replace, current, delta);
      },
    },
  ),
);

historyKey = documentKey();
useDiagramStore.subscribe(() => {
  if (documentKey() !== historyKey) startHistory();
});

export function storeHasFreshProject(): boolean {
  const state = useDiagramStore.getState();
  return Boolean(
    state.stateUpdatedAt > 0 &&
      state.activeProjectId &&
      state.dslText &&
      state.generatedProjects.some((project) => project.id === state.activeProjectId),
  );
}

/** Follows the system light or dark setting while the person has not picked a theme. Returns how to stop. */
export function followSystemTheme(): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia('(prefers-color-scheme: light)');
  const onChange = () => {
    if (readUiPreference('theme') === undefined) useDiagramStore.setState({ theme: query.matches ? 'light' : 'dark' });
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
