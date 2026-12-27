'use client';

import { useState } from 'react';
import { LayoutTemplate, Pencil, Plus, Trash2 } from 'lucide-react';
import { useDiagramStore } from '@/lib/state/store';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { Button, IconButton, Menu, Tooltip } from '@/components/ui';
import codopticExample from '../../examples/codoptic-how-it-works.txt';
import flowExample from '../../examples/flow.txt';
import tinyExample from '../../examples/tiny-flow.txt';
import sequenceExample from '../../examples/sequence.txt';
import umlExample from '../../examples/uml.txt';

export interface DefaultProject {
  id: string;
  label: string;
  dsl: string;
}

export const DEFAULT_PROJECTS: DefaultProject[] = [
  { id: 'default:how-codoptic-works', label: 'Codoptic', dsl: codopticExample as unknown as string },
  { id: 'default:saas', label: 'SaaS', dsl: flowExample as unknown as string },
  { id: 'default:flow', label: 'Flow', dsl: tinyExample as unknown as string },
  { id: 'default:sequence', label: 'Sequence', dsl: sequenceExample as unknown as string },
  { id: 'default:uml', label: 'UML', dsl: umlExample as unknown as string },
];

/** Saved projects, the new-project button and the built-in examples, in one row that scrolls sideways when it is full. */
export function ExampleLoader() {
  const activeProjectId = useDiagramStore((s) => s.activeProjectId);
  const generatedProjects = useDiagramStore((s) => s.generatedProjects);
  const dslText = useDiagramStore((s) => s.dslText);
  const openProject = useDiagramStore((s) => s.openProject);
  const addGeneratedProject = useDiagramStore((s) => s.addGeneratedProject);
  const removeGeneratedProject = useDiagramStore((s) => s.removeGeneratedProject);
  const renameGeneratedProject = useDiagramStore((s) => s.renameGeneratedProject);
  const reorderGeneratedProjects = useDiagramStore((s) => s.reorderGeneratedProjects);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  // id of the project whose deletion is pending confirmation
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const loadProject = (project: { id: string; dsl: string; multiLayer?: typeof generatedProjects[number]['multiLayer'] }) => {
    // Root Cause vs Logic: project tabs previously copied only the DSL, so reopening a generated multi-layer project
    // discarded its stored layer bundle and looked like it had been overwritten. Load the full stored project context
    // instead so the active tab, DSL, and layer navigator stay aligned.
    openProject(project);
  };

  const commitRename = () => {
    if (editingId && editingName.trim()) {
      renameGeneratedProject(editingId, editingName.trim());
    }
    setEditingId(null);
  };

  // Mouse users can drag a project to reorder it. Touch has no drag, so there the order stays as saved.
  const handleDrop = (targetId: string) => {
    if (!draggingId || draggingId === targetId) {
      setDraggingId(null);
      setDragOverId(null);
      return;
    }
    const fromIdx = generatedProjects.findIndex((p) => p.id === draggingId);
    const toIdx = generatedProjects.findIndex((p) => p.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const reordered = [...generatedProjects];
    const [moved] = reordered.splice(fromIdx, 1);
    if (!moved) return;
    reordered.splice(toIdx, 0, moved);
    reorderGeneratedProjects(reordered);
    setDraggingId(null);
    setDragOverId(null);
  };

  const pendingDeleteProject = generatedProjects.find((p) => p.id === pendingDeleteId);

  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-1" role="group" aria-label="Projects and examples">
      {generatedProjects.length === 0 ? (
        <Button icon={Plus} tone="go" onClick={() => void addGeneratedProject('project1', dslText)}>Save as project</Button>
      ) : (
        <IconButton
          icon={Plus}
          label="New project from the code"
          tip="Save this code as a project"
          tone="go"
          size="sm"
          onClick={() => void addGeneratedProject('project1', dslText)}
        />
      )}
      {generatedProjects.map((proj) => {
        const isActive = activeProjectId === proj.id;
        const isEditing = editingId === proj.id;
        return (
          <div
            key={proj.id}
            draggable={!isEditing}
            onDragStart={(e) => {
              setDraggingId(proj.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (proj.id !== draggingId) setDragOverId(proj.id);
            }}
            onDrop={(e) => {
              e.preventDefault();
              handleDrop(proj.id);
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDragOverId(null);
            }}
            className={`surface-transition flex shrink-0 items-center rounded-md border text-[13px] ${
              isActive ? 'border-accent/60 bg-accent/10' : 'border-ink-700 bg-ink-900'
            } ${draggingId === proj.id ? 'opacity-40' : ''} ${dragOverId === proj.id ? 'ring-1 ring-accent/60' : ''}`}
          >
            {isEditing ? (
              <input
                autoFocus
                aria-label="Project name"
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setEditingId(null);
                }}
                className="ui-target w-28 min-w-0 bg-transparent px-2.5 py-1.5 text-[13px] text-ink-100 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              />
            ) : (
              <button
                type="button"
                aria-pressed={isActive}
                onClick={() => loadProject(proj)}
                className={`ui-target min-w-0 truncate px-2.5 py-1.5 ${isActive ? 'text-ink-100' : 'text-ink-200 hover:text-ink-100'}`}
              >
                {proj.name}
              </button>
            )}
            <IconButton
              icon={Pencil}
              label={`Rename ${proj.name}`}
              size="sm"
              onClick={() => {
                setEditingId(proj.id);
                setEditingName(proj.name);
              }}
            />
            <IconButton icon={Trash2} label={`Delete ${proj.name}`} tone="stop" size="sm" onClick={() => setPendingDeleteId(proj.id)} />
          </div>
        );
      })}

      {generatedProjects.length > 0 && <span aria-hidden className="h-5 w-px shrink-0 bg-ink-700" />}

      <Menu
        label="Start from a template"
        align="start"
        items={DEFAULT_PROJECTS.map((proj) => ({
          id: proj.id,
          label: proj.label,
          checked: activeProjectId === proj.id,
          onSelect: () => loadProject({ id: proj.id, dsl: proj.dsl }),
        }))}
        trigger={(props) => (
          <Tooltip text="Start from a template">
            <button {...props} type="button" aria-label="Start from a template" className="ui-target inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-ink-700 bg-ink-900 text-ink-300 hover:bg-ink-800 hover:text-ink-100">
              <LayoutTemplate size={16} strokeWidth={1.9} aria-hidden />
            </button>
          </Tooltip>
        )}
      />

      <ConfirmDialog
        open={pendingDeleteId !== null}
        title="Delete project"
        message={`Delete "${pendingDeleteProject?.name ?? ''}" permanently? This cannot be undone.`}
        confirmLabel="Delete project"
        onConfirm={() => {
          if (pendingDeleteId) removeGeneratedProject(pendingDeleteId);
          setPendingDeleteId(null);
        }}
        onCancel={() => setPendingDeleteId(null)}
      />
    </div>
  );
}
