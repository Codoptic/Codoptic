'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { FilePlus, FileText, Layers3, PanelLeft, PanelRight, Plus, Sparkles, Bot, TriangleAlert } from 'lucide-react';
import { ProjectToolbar, type ProjectToolbarProps } from '@/components/diagram/ProjectToolbar';
import { DEFAULT_PROJECTS } from '@/components/editor/ExampleLoader';
import { Button, IconButton, Menu, Tooltip, type MenuItem } from '@/components/ui';
import { saveFailureMessage, useSaveFailures } from '@/lib/state/saveStatus';
import { MODE_ROUTES } from '@/components/shell/ModeToggle';
import { useDiagramStore, type Mode } from '@/lib/state/store';

const DEFAULT_NAME = 'Untitled diagram';

export interface TopBarProps extends Pick<
  ProjectToolbarProps,
  'onCopyPng' | 'onExportPng' | 'onExportSvg' | 'onOpenExport' | 'onResetLayout' | 'onCheckAgainstCode'
> {
  /** Panel switches. Hidden on a phone, where the page shows one panel at a time. */
  showPanelSwitches: boolean;
  isCodeOpen: boolean;
  isInspectorOpen: boolean;
  onToggleCode: () => void;
  onToggleInspector: () => void;
}

/**
 * The diagram toolbar: one row that never wraps. The name and New on the left; panel switches and the project actions on the
 * right. Undo, redo, fit and zoom sit on the canvas itself.
 */
export function TopBar({ showPanelSwitches, isCodeOpen, isInspectorOpen, onToggleCode, onToggleInspector, ...actions }: TopBarProps) {
  const router = useRouter();
  const notSaved = saveFailureMessage(useSaveFailures());
  const pathname = usePathname();
  const setMode = useDiagramStore((s) => s.setMode);
  const addGeneratedProject = useDiagramStore((s) => s.addGeneratedProject);
  const openProject = useDiagramStore((s) => s.openProject);
  const activeProjectId = useDiagramStore((s) => s.activeProjectId);
  const generatedProjects = useDiagramStore((s) => s.generatedProjects);
  const [projectName, setProjectName] = useState(DEFAULT_NAME);
  // Read after the first paint: the server renders the default, and React keeps the server's text in a field, so a saved name
  // read any earlier was in the state and never on the screen.
  useEffect(() => setProjectName(readStoredName()), []);
  // The first visit shows an example without opening it as a project, so it is known by its text. A name already given stays.
  const exampleName = useDiagramStore((s) => (s.activeProjectId ? null : exampleNameFor(s.dslText)));
  useEffect(() => {
    if (!exampleName || readStoredName() !== DEFAULT_NAME) return;
    setProjectName(exampleName);
    storeName(exampleName);
  }, [exampleName]);
  // Whichever project is open shows its own name, however it was opened. A name typed here is kept only until another opens.
  const openName = openProjectName(activeProjectId, generatedProjects);
  useEffect(() => {
    if (!openName) return;
    setProjectName(openName);
    storeName(openName);
  }, [openName]);

  const renameGeneratedProject = useDiagramStore((s) => s.renameGeneratedProject);
  const changeName = (name: string) => {
    setProjectName(name);
    storeName(name);
    // One name: what is typed here is what the tab and the saved project are called.
    if (activeProjectId && name.trim() && generatedProjects.some((project) => project.id === activeProjectId)) renameGeneratedProject(activeProjectId, name);
  };

  const go = (mode: Mode) => {
    setMode(mode);
    const href = MODE_ROUTES[mode];
    if (pathname !== href) router.push(href);
  };

  const newItems: MenuItem[] = [
    { id: 'blank', label: 'Blank diagram', hint: 'Start with an empty canvas', icon: FilePlus, onSelect: () => void addGeneratedProject('Blank diagram', '') },
    ...DEFAULT_PROJECTS.map((project) => ({
      id: `example:${project.id}`,
      label: `Example: ${project.label}`,
      hint: 'Replaces the diagram in the code panel',
      icon: FileText,
      separated: project === DEFAULT_PROJECTS[0],
      onSelect: () => openProject({ id: project.id, dsl: project.dsl }),
    })),
    { id: 'repo', label: 'From a repository', hint: 'One diagram of a codebase', icon: Bot, separated: true, onSelect: () => go('agent') },
    { id: 'layers', label: 'Layers from a repository', hint: 'Linked diagrams of a codebase', icon: Layers3, onSelect: () => go('multi-layer') },
    { id: 'idea', label: 'From an idea', hint: 'Describe it and get a diagram', icon: Sparkles, onSelect: () => go('custom-prompt') },
  ];

  return (
    <header className="z-20 flex h-12 shrink-0 flex-nowrap items-center gap-2 border-b border-ink-700 bg-ink-900 px-3">
      <Menu
        label="New diagram"
        items={newItems}
        align="start"
        width={300}
        trigger={(props) => (
          <Button icon={Plus} tone="go" filled={false} aria-label="New diagram" className="shrink-0 px-2.5" {...props}>
            New
          </Button>
        )}
      />
      <input
        aria-label="Diagram name"
        value={projectName}
        onChange={(event) => changeName(event.target.value)}
        onBlur={() => projectName.trim() === '' && changeName(DEFAULT_NAME)}
        className="ui-target min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-[15px] font-semibold text-ink-100 hover:border-ink-700 focus:border-accent"
      />
      {notSaved && (
        <Tooltip text={notSaved}>
          <span role="alert" tabIndex={0} className="flex shrink-0 items-center gap-1.5 px-1 text-[13px] text-warn">
            <TriangleAlert size={16} aria-hidden /> Not saved
          </span>
        </Tooltip>
      )}
      {showPanelSwitches && (
        <div className="flex shrink-0 items-center gap-1">
          <IconButton icon={PanelLeft} label={isCodeOpen ? 'Hide code panel' : 'Show code panel'} pressed={isCodeOpen} onClick={onToggleCode} />
          <IconButton icon={PanelRight} label={isInspectorOpen ? 'Hide details panel' : 'Show details panel'} pressed={isInspectorOpen} onClick={onToggleInspector} />
        </div>
      )}
      <ProjectToolbar projectName={projectName} onProjectNameChange={changeName} {...actions} />
    </header>
  );
}

const NAME_KEY = 'codoptic:project-name';

/** The name of the project that is open: its saved name, or the label of an example. Null when no project is open. */
export function openProjectName(activeProjectId: string | null, projects: ReadonlyArray<{ id: string; name: string }>): string | null {
  if (!activeProjectId) return null;
  const saved = projects.find((project) => project.id === activeProjectId);
  if (saved) return saved.name;
  return DEFAULT_PROJECTS.find((project) => project.id === activeProjectId)?.label ?? null;
}

/** The label of the example this text is, unchanged; null for any other text. */
export function exampleNameFor(dsl: string): string | null {
  return DEFAULT_PROJECTS.find((project) => project.dsl === dsl)?.label ?? null;
}

function storeName(name: string) {
  try {
    window.sessionStorage.setItem(NAME_KEY, name);
  } catch {
    // Session storage can be blocked; the name then resets on reload, which is harmless.
  }
}

function readStoredName(): string {
  if (typeof window === 'undefined') return DEFAULT_NAME;
  try {
    return window.sessionStorage.getItem(NAME_KEY)?.trim() || DEFAULT_NAME;
  } catch {
    return DEFAULT_NAME;
  }
}
