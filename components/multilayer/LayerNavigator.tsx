'use client';

import { useState } from 'react';
import { Layers3, Trash2 } from 'lucide-react';
import { useDiagramStore } from '@/lib/state/store';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { useAppDialogs } from '@/components/shared/useAppDialogs';
import { IconButton } from '@/components/ui';

/** The layers of a multi-layer diagram. Each layer is a button; its remove control is always visible, not only on hover. */
export function LayerNavigator() {
  const ml = useDiagramStore((s) => s.multiLayer);
  const active = useDiagramStore((s) => s.activeLayer);
  const setActive = useDiagramStore((s) => s.setActiveLayer);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const clearOverrides = useDiagramStore((s) => s.clearOverrides);
  const removeLayer = useDiagramStore((s) => s.removeLayer);
  const overrides = useDiagramStore((s) => s.overrides);
  const { confirm, dialogs } = useAppDialogs();

  // name of the layer pending deletion, or null when the dialog is closed
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  if (!ml) return null;

  // Moved boxes belong to the layer on screen; switching puts them back, so say so first.
  const select = async (name: string, dsl: string) => {
    const moved = Object.values(overrides).some((scope) => Object.keys(scope).length > 0);
    if (name !== active && moved && !(await confirm({
      title: 'Switch layer?',
      message: 'Boxes you moved on this layer will go back to their automatic place.',
      confirmLabel: 'Switch layer',
    }))) return;
    setActive(name);
    clearOverrides();
    setDsl(dsl);
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const wasActive = active === pendingDelete;
    removeLayer(pendingDelete);
    // Clear leftover drag/layout overrides when the active layer is removed
    if (wasActive) clearOverrides();
    setPendingDelete(null);
  };

  const chip = (name: string, isActive: boolean) =>
    `ui-target shrink-0 rounded-md px-2.5 py-1.5 text-[13px] transition-colors ${
      isActive ? 'bg-accent/15 text-ink-100' : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
    }`;

  return (
    <>
      <nav aria-label="Layers" className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-ink-700 bg-ink-900 px-2 py-1.5">
        <Layers3 size={16} aria-hidden className="ml-1 mr-0.5 shrink-0 text-ink-400" />
        <span className="mr-1 shrink-0 text-[13px] text-ink-400">Layers</span>

        {/* Overview is the whole system, and cannot be removed. */}
        <button type="button" aria-current={active === 'overview' ? 'true' : undefined} onClick={() => void select('overview', ml.overview.dsl)} className={chip('overview', active === 'overview')}>
          Overview
        </button>

        {ml.layers.map((l) => {
          const isActive = active === l.name;
          return (
            <span
              key={l.name}
              className={`flex shrink-0 items-center rounded-md border ${isActive ? 'border-accent/50 bg-accent/10' : 'border-ink-700 bg-ink-900'}`}
            >
              <button type="button" title={l.description} aria-current={isActive ? 'true' : undefined} onClick={() => void select(l.name, l.dsl)} className={`${chip(l.name, isActive)} rounded-r-none`}>
                {l.name}
              </button>
              <IconButton icon={Trash2} label={`Remove layer ${l.name}`} tone="stop" size="sm" onClick={() => setPendingDelete(l.name)} />
            </span>
          );
        })}
      </nav>

      {dialogs}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete layer"
        message={`Delete "${pendingDelete}" permanently? This cannot be undone.`}
        confirmLabel="Delete layer"
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}
