import { describe, expect, it } from 'vitest';
import { suggestServerResources, serverResourceToken } from '../serverResourceMentions';

const resources = [
  { server: 'notion', uri: 'notion://page/abc', name: 'Roadmap' },
  { server: 'sentry', uri: 'sentry://issue/9', name: 'Crash on save' },
  { server: 'notion', uri: 'notion://page/def', name: 'Release notes' },
];

describe('suggestServerResources', () => {
  it('names each resource by its server and inserts the server:uri token', () => {
    const [first] = suggestServerResources(resources, '@road');
    expect(first).toMatchObject({ type: 'resource', basename: 'Roadmap', parentPath: 'notion', relativePath: 'notion:notion://page/abc' });
    expect(serverResourceToken(first!)).toBe('@notion:notion://page/abc');
  });

  it('matches the server name as well as the resource name', () => {
    expect(suggestServerResources(resources, '@sentry').map((item) => item.basename)).toEqual(['Crash on save']);
  });

  it('offers no more than a few, so resources do not crowd out files', () => {
    expect(suggestServerResources(resources, '@', 2)).toHaveLength(2);
  });

  it('offers nothing when no server has resources', () => {
    expect(suggestServerResources([], '@road')).toEqual([]);
  });
});
