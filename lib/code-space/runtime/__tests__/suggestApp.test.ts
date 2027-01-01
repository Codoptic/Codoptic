import { describe, expect, it } from 'vitest';
import type { CatalogueApp } from '@/lib/plugins/types';
import { matchUnconnectedApps, suggestAppAnswer } from '../mcp/suggestApp';
import { CATALOGUE } from '@/lib/plugins/catalogue';

describe('matchUnconnectedApps: up to three catalogue apps the person has not connected', () => {
  it('finds Neon for a request about Postgres slow queries, and never a connected app', () => {
    const matches = matchUnconnectedApps('slow queries in postgres', new Set());
    expect(matches.map((app) => app.id)).toContain('neon');
    expect(matches.length).toBeLessThanOrEqual(3);
    const withNeon = matchUnconnectedApps('slow queries in postgres', new Set(['neon']));
    expect(withNeon.map((app) => app.id)).not.toContain('neon');
  });

  it('returns nothing for a request no app matches', () => {
    expect(matchUnconnectedApps('qwxz zzz', new Set())).toEqual([]);
  });

  it('a day or a filler word is not a need: "tomorrow" does not offer Tomorrow.io, and the weather does', () => {
    expect(matchUnconnectedApps('remind me tomorrow to call the bank', new Set())).toEqual([]);
    expect(matchUnconnectedApps('rename the function tomorrow in utils', new Set()).map((app) => app.id)).not.toContain('tomorrow-io');
    expect(matchUnconnectedApps('will it rain tomorrow', new Set()).map((app) => app.id)).toContain('tomorrow-io');
    expect(matchUnconnectedApps('weather in paris tomorrow', new Set()).map((app) => app.id)).toEqual(['tomorrow-io']);
  });

  it('a weak match is not offered beside one that fits', () => {
    expect(matchUnconnectedApps('what is on my calendar tomorrow', new Set()).map((app) => app.id)).not.toContain('honeycomb');
  });

  it('only ever returns apps from the catalogue', () => {
    const ids = new Set(CATALOGUE.map((app: CatalogueApp) => app.id));
    for (const app of matchUnconnectedApps('deploy my website', new Set())) expect(ids.has(app.id)).toBe(true);
  });
});

describe('suggestAppAnswer: the reply the run gets', () => {
  it('names the app, its address on the Plugins page, and that the run goes on without it', () => {
    const answer = suggestAppAnswer([CATALOGUE.find((app) => app.id === 'neon')!]);
    expect(answer.content).toContain('/plugins?app=neon');
    expect(answer.content).toContain('goes on without it');
    expect(answer.content).toContain('told when it is connected');
    expect(answer.isError).toBeFalsy();
  });

  it('says nothing matched, without a card', () => {
    const answer = suggestAppAnswer([]);
    expect(answer.content).toContain('No app');
  });
});
