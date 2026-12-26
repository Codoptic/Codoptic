import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { EvidenceBadges } from '../EvidenceBadges';
import { evidenceKey } from '../useNodeEvidence';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(ui: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(ui));
  return container;
}

describe('EvidenceBadges', () => {
  const nodes = [
    { id: 'n1', name: 'Auth' },
    { id: 'n2', name: 'Gone' },
    { id: 'n3', name: 'Plain' },
  ];
  const boxes = {
    n1: { x: 0, y: 0, width: 100, height: 40 },
    n2: { x: 200, y: 0, width: 100, height: 40 },
    n3: { x: 0, y: 100, width: 100, height: 40 },
  };
  const evidence = {
    Auth: { state: 'linked' as const, text: 'Linked to its source' },
    Gone: { state: 'removed' as const, text: 'Removed: the source is gone or cannot be read' },
  };

  it('shows one labelled icon per sourced box, with the state in words, and none for a box without evidence', () => {
    const el = render(<EvidenceBadges evidence={evidence} nodes={nodes} boxes={boxes} viewport={{ x: 0, y: 0, scale: 1 }} />);
    const badges = el.querySelectorAll('[data-evidence]');
    expect([...badges].map((b) => b.getAttribute('data-evidence'))).toEqual(['linked', 'removed']);
    expect(el.querySelector('[aria-label="Linked to its source"]')).not.toBeNull();
  });

  it('sits outside the picture, so exports (which read the scene) never include it, and ignores the pointer', () => {
    const el = render(<EvidenceBadges evidence={evidence} nodes={nodes} boxes={boxes} viewport={{ x: 0, y: 0, scale: 1 }} />);
    const layer = el.querySelector('[data-evidence-layer]');
    expect(layer?.className).toContain('pointer-events-none');
    expect(layer?.closest('svg')).toBeNull();
  });
});

describe('evidenceKey', () => {
  it('differs by commit and by diagram text, so a new commit or edit is checked again', () => {
    const a = evidenceKey('/repo', 'abc', 'A [source: "a.ts:1"]');
    expect(evidenceKey('/repo', 'def', 'A [source: "a.ts:1"]')).not.toBe(a);
    expect(evidenceKey('/repo', 'abc', 'A [source: "a.ts:2"]')).not.toBe(a);
    expect(evidenceKey('/repo', 'abc', 'A [source: "a.ts:1"]')).toBe(a);
  });
});
