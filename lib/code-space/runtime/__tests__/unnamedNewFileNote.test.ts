import { describe, expect, it } from 'vitest';
import { namedFilesOf, unnamedNewFiles } from '../completionEvidence';

// Live probe P06 (rerun 3, attempt 2): "Cache only `getWeather` in src/api.mjs, 5 minutes." and the agent created src/cache.mjs for the cache.
// The prompt already says a named file is where the change goes. This is the reminder at the moment a source file nobody named is created.

describe('namedFilesOf', () => {
  it('reads paths with an extension from the request', () => {
    expect(namedFilesOf('Cache only `getWeather` in src/api.mjs, 5 minutes.')).toEqual(['src/api.mjs']);
    expect(namedFilesOf('Fix ./lib/cart.ts and update README.md')).toEqual(['lib/cart.ts', 'README.md']);
    expect(namedFilesOf('Make it faster')).toEqual([]);
    expect(namedFilesOf('version 1.2 is out; see example.com')).toEqual([]);
  });
});

describe('unnamedNewFiles', () => {
  const task = 'Cache only `getWeather` in src/api.mjs, 5 minutes.';
  it('lists a created source file the request did not name', () => {
    expect(unnamedNewFiles(task, ['src/cache.mjs'])).toEqual(['src/cache.mjs']);
  });
  it('does not list the named file, a test, a doc or a manifest', () => {
    expect(unnamedNewFiles(task, ['src/api.mjs', 'src/api.test.mjs', 'test/cache.test.mjs', 'docs/cache.md', 'package.json'])).toEqual([]);
  });
  it('lists nothing when the request names no file, or asks for a new file or module', () => {
    expect(unnamedNewFiles('Add caching.', ['src/cache.mjs'])).toEqual([]);
    expect(unnamedNewFiles('Add a cache module for src/api.mjs', ['src/cache.mjs'])).toEqual([]);
    expect(unnamedNewFiles('Extract the cache from src/api.mjs into a helper', ['src/cache.mjs'])).toEqual([]);
  });
});
