import { beforeEach, describe, expect, it, vi } from 'vitest';

const drafts = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../../cache/draftCache', async (original) => ({ ...(await original<object>()), loadDraft: async (id: string) => drafts.get(id) ?? null, saveDraft: async () => undefined, saveProjectCatalog: async () => undefined }));

import { fixRefusal, fixTarget } from '../fixResult';
import type { StoredProject } from '../projectStorage';
import { useDiagramStore } from '../store';

const project = (id: string, dsl: string): StoredProject => ({ id, name: id, dsl, createdAt: 1 }) as StoredProject;
const onDisk = () => (JSON.parse(localStorage.getItem('codoptic:projects:v1') ?? '[]') as StoredProject[]).map((item) => item.dsl);
const store = () => useDiagramStore.getState();

beforeEach(() => {
  vi.useRealTimers();
  drafts.clear();
  store().reorderGeneratedProjects([project('a', 'A'), project('b', 'B')]);
  store().openProject(project('a', 'A'));
});

describe('AI Fix', () => {
  it('is not applied over text typed since, or over another diagram', () => {
    const asked = fixTarget();
    expect(fixRefusal(asked)).toBeNull();
    store().setDsl('A and more');
    expect(fixRefusal(asked)).toMatch(/your text was kept/);
    store().openProject(project('b', 'A'));
    expect(fixRefusal(asked)).toMatch(/another diagram/);
  });
});

describe('typing in a project', () => {
  it('writes the disk once after a pause, and at once when the page goes', () => {
    vi.useFakeTimers();
    for (const text of ['A1', 'A12', 'A123']) store().setDsl(text);
    expect(onDisk()).toEqual(['A', 'B']);
    vi.advanceTimersByTime(500);
    expect(onDisk()).toEqual(['A123', 'B']);
    store().setDsl('A1234');
    window.dispatchEvent(new Event('pagehide'));
    expect(onDisk()).toEqual(['A1234', 'B']);
  });

  it('is not undone by a later change to the list', () => {
    vi.useFakeTimers();
    store().setDsl('A9');
    store().renameGeneratedProject('b', 'bee');
    vi.advanceTimersByTime(500);
    expect(onDisk()).toEqual(['A9', 'B']);
  });
});

describe('opening a project', () => {
  it('brings its moved boxes back, however recent the edits elsewhere', async () => {
    const overrides = { nodes: { n: { x: 5, y: 6 } }, groups: {}, edges: {} };
    drafts.set('b', { dslText: 'B', overrides, updatedAt: 1, activeProjectId: 'b', generatedProjects: [] });
    store().setDsl('A edited just now');
    store().openProject(project('b', 'B'));
    await vi.waitFor(() => expect(store().overrides).toEqual(overrides));
    expect(store().dslText).toBe('B');
  });
});

describe('a key check', () => {
  it('says nothing once the key or model it was about has changed', () => {
    const id = store().provider.provider;
    const checked = () => store().providerChecks[id];
    store().setProviderCheck(id, { ok: true, checkedAt: 1 });
    store().setProvider({ localTemperature: 0.4 });
    expect(checked()).toBeDefined();
    store().setProvider({ apiKey: 'another' });
    expect(checked()).toBeUndefined();
  });
});
