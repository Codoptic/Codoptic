import { describe, expect, it } from 'vitest';
import { remoteUrlProblem } from '@/lib/code-space/runtime/mcp/configFile';
import { CATALOGUE } from '../catalogue';
import { CATEGORIES } from '../types';

describe('the app catalogue', () => {
  it('names each app once, in a form its tools can carry', () => {
    const ids = CATALOGUE.map((app) => app.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(/^[a-z][a-z0-9-]{0,23}$/);
  });
  it('gives every app one way to be reached: a secure address, or a program at an exact version', () => {
    for (const app of CATALOGUE) {
      expect(Boolean(app.url) !== Boolean(app.command), app.id).toBe(true);
      if (app.url) {
        const url = new URL(app.url);
        expect(url.protocol, app.id).toBe('https:');
        expect(remoteUrlProblem(url, 'user'), app.id).toBeNull();
      }
      if (app.command) expect(app.command.args.join(' '), app.id).toMatch(/@\d+\.\d+\.\d+(\s|$)/);
    }
  });
  it('says what each app does and offers something to try, in short plain words', () => {
    for (const app of CATALOGUE) {
      expect(CATEGORIES, app.id).toContain(app.category);
      expect(app.purpose.length, app.id).toBeLessThanOrEqual(70);
      expect(app.purpose, app.id).toMatch(/\.$/);
      expect(app.tries.length, app.id).toBeGreaterThanOrEqual(2);
      expect(app.docs, app.id).toMatch(/^https:\/\//);
    }
    expect(CATALOGUE.filter((app) => app.popular).length).toBeGreaterThan(8);
  });
});
