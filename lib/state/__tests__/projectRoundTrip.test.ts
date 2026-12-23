import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../cache/draftCache', () => ({
  deleteDraft: vi.fn(async () => undefined),
  loadDraft: vi.fn(async () => null),
  saveDraft: vi.fn(async () => undefined),
  writeDraftShadow: vi.fn(() => undefined),
  saveProjectCatalog: vi.fn(async () => undefined),
  loadProjectCatalog: vi.fn(async () => null),
  saveGenerationRun: vi.fn(async () => undefined),
}));

import { useDiagramStore } from '../store';
import { buildProjectFile, applySnapshot, currentSnapshot } from '../projectSnapshot';
import { projectFileSchema, describeSchemaError } from '../projectSchema';
import { openDiagramText } from '../../import/openDiagram';

describe('project round trip through the editor', () => {
  beforeEach(() => {
    useDiagramStore.getState().setDsl('');
    useDiagramStore.setState({ overrides: { nodes: {}, groups: {}, edges: {} }, viewport: { x: 0, y: 0, scale: 1 } });
  });

  it('save -> file -> open restores the text, positions, viewport and diagram type', () => {
    useDiagramStore.getState().setDsl('Web [label: "Web, app"]\nAPI\nWeb > API: "calls"\n');
    useDiagramStore.setState({
      overrides: { nodes: { Web: { x: 40, y: 80 } }, groups: {}, edges: { 'e-1': { bends: [{ x: 3, y: 4 }] } } },
      viewport: { x: 12, y: -6, scale: 1.25 },
      diagramType: 'sequence',
    });
    const saved = buildProjectFile('Shop', 1_700_000_000_000);
    const text = JSON.stringify(saved, null, 2);

    // Reset the editor so the test proves the file alone restores the state.
    useDiagramStore.getState().setDsl('');
    useDiagramStore.setState({ overrides: { nodes: {}, groups: {}, edges: {} }, viewport: { x: 0, y: 0, scale: 1 }, diagramType: 'architecture' });

    const opened = openDiagramText(text, 'shop.diagram.json');
    expect(opened.kind).toBe('project');
    if (opened.kind !== 'project') return;
    applySnapshot({ dsl: opened.project.dsl, overrides: opened.project.overrides, diagramType: opened.project.diagramType }, opened.project.viewport);

    const state = useDiagramStore.getState();
    expect(state.dslText).toBe(saved.dsl);
    expect(state.overrides).toEqual(saved.overrides);
    expect(state.viewport).toEqual(saved.viewport);
    expect(state.diagramType).toBe('sequence');
    expect(currentSnapshot()).toEqual({ dsl: saved.dsl, overrides: saved.overrides, diagramType: 'sequence' });
  });

  it('a file written with CRLF endings opens to the same text', () => {
    useDiagramStore.getState().setDsl('A > B\n');
    const text = JSON.stringify(buildProjectFile('Crlf', 1)).replace(/\n/g, '\r\n');
    const opened = openDiagramText(text, 'crlf.diagram.json');
    expect(opened.kind === 'project' ? opened.project.dsl : null).toBe('A > B\n');
  });
});

describe('projectFileSchema', () => {
  const base = buildProjectFile('Shop', 1);

  it('accepts a file the app wrote', () => {
    expect(projectFileSchema.safeParse(base).success).toBe(true);
  });

  it('drops extra fields rather than passing them to the editor', () => {
    const parsed = projectFileSchema.parse({ ...base, injected: '<script>' });
    expect('injected' in parsed).toBe(false);
  });

  it('rejects overrides that are not numbers', () => {
    const bad = { ...base, overrides: { nodes: { Web: { x: 'left' } }, groups: {}, edges: {} } };
    const result = projectFileSchema.safeParse(bad);
    expect(result.success).toBe(false);
    if (!result.success) expect(describeSchemaError(result.error)).toMatch(/overrides\.nodes/);
  });

  it('rejects a non-finite viewport scale', () => {
    expect(projectFileSchema.safeParse({ ...base, viewport: { x: 0, y: 0, scale: Infinity } }).success).toBe(false);
  });

  it('rejects a negative saved time', () => {
    expect(projectFileSchema.safeParse({ ...base, savedAt: -1 }).success).toBe(false);
  });

  it('describes a missing field in plain words', () => {
    const { dsl: _dsl, ...withoutDsl } = base;
    void _dsl;
    const result = projectFileSchema.safeParse(withoutDsl);
    expect(result.success).toBe(false);
    if (!result.success) expect(describeSchemaError(result.error)).toMatch(/"dsl"/);
  });
});
