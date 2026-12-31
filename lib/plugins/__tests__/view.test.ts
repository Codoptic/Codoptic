import { describe, expect, it } from 'vitest';
import { CATALOGUE } from '../catalogue';
import type { AppTool, CatalogueApp } from '../types';
import { choicesFor, editDistance, firstTry, groupForAdd, linkedApp, monogram, needMark, needsFirst, searchApps, STATE_WORDS, tileTone, toolGroups, toolWords } from '../view';

const app = (over: Partial<CatalogueApp>): CatalogueApp => ({ id: 'x', name: 'X', purpose: 'Does a thing.', category: 'Data', signIn: 'browser', tries: [], ...over });

describe('editDistance', () => {
  it('counts single edits, including a swapped pair', () => {
    expect(editDistance('neon', 'neon')).toBe(0);
    expect(editDistance('nean', 'neon')).toBe(1);
    expect(editDistance('neno', 'neon')).toBe(1);
    expect(editDistance('nwon', 'neon')).toBe(1);
    expect(editDistance('cat', 'dog')).toBe(3);
  });
});

describe('searchApps', () => {
  const apps = [app({ id: 'neon', name: 'Neon', purpose: 'Manage Postgres databases.', category: 'Data' }), app({ id: 'sentry', name: 'Sentry', purpose: 'Find errors in production.', category: 'Monitoring' })];

  it('returns everything for an empty query', () => {
    expect(searchApps(apps, '  ')).toHaveLength(2);
  });

  it('matches the name, the purpose and the category, ignoring case', () => {
    expect(searchApps(apps, 'NEON').map((a) => a.id)).toEqual(['neon']);
    expect(searchApps(apps, 'postgres').map((a) => a.id)).toEqual(['neon']);
    expect(searchApps(apps, 'monitoring').map((a) => a.id)).toEqual(['sentry']);
  });

  it('forgives a small typing slip in a longer word', () => {
    expect(searchApps(apps, 'nean').map((a) => a.id)).toEqual(['neon']);
    expect(searchApps(apps, 'sentrey').map((a) => a.id)).toEqual(['sentry']);
  });

  it('does not forgive a slip in a short word', () => {
    expect(searchApps(apps, 'nun')).toEqual([]);
  });

  it('needs every word of the query to match', () => {
    expect(searchApps(apps, 'neon errors')).toEqual([]);
  });

  it('puts a name that starts with the query first', () => {
    const list = [app({ id: 'a', name: 'Big Neon', purpose: 'neon' }), app({ id: 'b', name: 'Neon Two' })];
    expect(searchApps(list, 'neon').map((a) => a.id)).toEqual(['b', 'a']);
  });
});

describe('groupForAdd', () => {
  it('lists popular apps first, then the other apps by category in the catalogue order', () => {
    const list = [app({ id: 'a', category: 'Monitoring' }), app({ id: 'b', category: 'Cloud and hosting', popular: true }), app({ id: 'c', category: 'Cloud and hosting' }), app({ id: 'd', category: 'Data' })];
    const grouped = groupForAdd(list);
    expect(grouped.popular.map((a) => a.id)).toEqual(['b']);
    expect(grouped.groups.map((g) => g.category)).toEqual(['Cloud and hosting', 'Data', 'Monitoring']);
    expect(grouped.groups[0]?.apps.map((a) => a.id)).toEqual(['c']);
  });

  it('covers the whole catalogue with no app twice', () => {
    const grouped = groupForAdd(CATALOGUE);
    const ids = [...grouped.popular, ...grouped.groups.flatMap((g) => g.apps)].map((a) => a.id);
    expect(new Set(ids).size).toBe(CATALOGUE.length);
  });
});

describe('monogram and tile tone', () => {
  it('uses the first letters of the first two words, or the first two letters of one word', () => {
    expect(monogram('Scholar Gateway')).toBe('SG');
    expect(monogram('AWS')).toBe('AW');
    expect(monogram('  ')).toBe('?');
  });

  it('gives the same colour for the same id every time', () => {
    expect(tileTone('neon')).toBe(tileTone('neon'));
    expect(tileTone('neon')).toMatch(/text-/);
  });
});

describe('state words and marks', () => {
  it('has a word for every state', () => {
    expect(STATE_WORDS).toEqual({ connecting: 'Signing in', on: 'On', expired: 'Sign in again', failed: 'Not answering', off: 'Off' });
  });

  it('marks what needs a key, set-up or this Mac', () => {
    expect(needMark(app({ signIn: 'key' }))).toBe('Needs a key');
    expect(needMark(app({ signIn: 'own_client' }))).toBe('Needs set-up');
    expect(needMark(app({ signIn: 'mac' }))).toBe('Uses this Mac');
    expect(needMark(app({ signIn: 'browser' }))).toBeNull();
  });
});

describe('tools', () => {
  const tool = (name: string, kind: AppTool['kind'], alwaysAsks = false): AppTool => ({ name, description: '', kind, permission: 'ask', alwaysAsks });

  it('groups tools as Reads, Changes and Deletes, and leaves out an empty group', () => {
    const groups = toolGroups([tool('a', 'read'), tool('b', 'delete'), tool('c', 'read')]);
    expect(groups.map((g) => g.label)).toEqual(['Reads', 'Deletes']);
    expect(groups[0]?.tools.map((t) => t.name)).toEqual(['a', 'c']);
  });

  it('offers Allow, Ask and Block, but only Ask and Block for a tool that always asks', () => {
    expect(choicesFor(tool('a', 'read'))).toEqual(['allow', 'ask', 'block']);
    expect(choicesFor(tool('a', 'delete', true))).toEqual(['ask', 'block']);
  });
});

describe('firstTry', () => {
  it('gives the shortest example ask, so the line stays short', () => {
    expect(firstTry(app({ tries: ['Make a branch to test this migration', 'Find my slowest queries'] }))).toBe('Find my slowest queries');
    expect(firstTry(app({ tries: [] }))).toBeNull();
  });
});

describe('the Connected part', () => {
  it('puts an app that is not answering or needs a sign-in first, keeping the rest in order', () => {
    const apps = [{ id: 'a', state: 'on' }, { id: 'b', state: 'expired' }, { id: 'c', state: 'off' }, { id: 'd', state: 'failed' }, { id: 'e', state: 'on' }] as const;
    expect(needsFirst(apps).map((app) => app.id)).toEqual(['b', 'd', 'a', 'c', 'e']);
  });
});

describe('the words for a tool name', () => {
  it('shows the name as words and keeps the exact name for the tooltip', () => {
    expect(toolWords('run_sql')).toBe('run sql');
    expect(toolWords('list-projects')).toBe('list projects');
    expect(toolWords('search')).toBe('search');
  });
});

describe('a link to one app', () => {
  it('reads the app id from the address, and nothing when there is none', () => {
    expect(linkedApp('?app=sentry')).toBe('sentry');
    expect(linkedApp('?app=%20neon%20')).toBe('neon');
    expect(linkedApp('?other=1')).toBeNull();
    expect(linkedApp('')).toBeNull();
  });
});
