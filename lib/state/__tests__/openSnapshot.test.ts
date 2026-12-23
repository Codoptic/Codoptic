import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../cache/draftCache', () => ({
  deleteDraft: vi.fn(async () => undefined), loadDraft: vi.fn(async () => null), saveDraft: vi.fn(async () => undefined), writeDraftShadow: vi.fn(),
  saveProjectCatalog: vi.fn(async () => undefined), loadProjectCatalog: vi.fn(async () => null), saveGenerationRun: vi.fn(async () => undefined),
}));
const kept = vi.hoisted(() => ({ versions: [] as Array<{ projectName: string; label: string; dsl: string; overrides: unknown }>, saved: null as null | { dsl: string; overrides: unknown } }));
vi.mock('../persistence', () => ({ loadProject: vi.fn(async () => kept.saved) }));
vi.mock('../versionStore', () => ({
  VERSION_LABEL_MAX: 120,
  listVersions: vi.fn(async () => kept.versions),
  saveVersion: vi.fn(async (version: (typeof kept.versions)[number]) => { kept.versions.unshift(version); }),
}));

import { keepCurrent, openSnapshot } from '../projectSnapshot';
import { useDiagramStore } from '../store';

const empty = { nodes: {}, groups: {}, edges: {} };

beforeEach(() => {
  kept.versions = [];
  kept.saved = null;
  useDiagramStore.setState({ dslText: 'Mine', overrides: empty, activeProjectId: null, generatedProjects: [] });
});

describe('opening another diagram', () => {
  it('leaves an open generated project as it was', () => {
    const project = { id: 'g1', name: 'Generated', dsl: 'Generated' } as never;
    useDiagramStore.setState({ dslText: 'Generated', generatedProjects: [project], activeProjectId: 'g1' });
    openSnapshot({ dsl: 'Opened', overrides: empty, diagramType: 'architecture' });
    const state = useDiagramStore.getState();
    expect(state.dslText).toBe('Opened');
    expect(state.activeProjectId).toBeNull();
    expect(state.generatedProjects[0]!.dsl).toBe('Generated');
  });

  it('keeps unsaved work as a version, once, and not work that is saved already', async () => {
    expect(await keepCurrent('p', 'Before opening x')).toBe(true);
    await keepCurrent('p', 'Before opening y');
    expect(kept.versions).toMatchObject([{ projectName: 'p', label: 'Before opening x', dsl: 'Mine' }]);
    kept.versions = [];
    kept.saved = { dsl: 'Mine', overrides: empty };
    await keepCurrent('p', 'Before opening z');
    expect(kept.versions).toEqual([]);
  });
});
