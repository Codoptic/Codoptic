import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkSearxngAddress, DockerResult, DockerRun, ensureSearxngConfig, managedAddress, managedStatus, SEARXNG_CONTAINER, SEARXNG_IMAGE, searxngSearch, startManaged, stopManaged, SearxngError } from '../searxng';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'searxng-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (stdout = ''): DockerResult => ({ code: 0, stdout, stderr: '' });
const fail: DockerResult = { code: 1, stdout: '', stderr: 'no' };
const MISSING: DockerResult = { code: 'ENOENT', stdout: '', stderr: '' };

/** A fake docker: answers from a small table of argument prefixes and records every call. */
function fakeDocker(answers: Array<[string, DockerResult]>) {
  const calls: string[][] = [];
  const run: DockerRun = vi.fn(async (args: string[]) => {
    calls.push(args);
    const hit = answers.find(([prefix]) => args.join(' ').startsWith(prefix));
    return hit ? hit[1] : fail;
  });
  return { run, calls };
}

describe('checkSearxngAddress', () => {
  it('accepts http and https and drops a trailing slash', () => {
    expect(checkSearxngAddress('https://search.example.net/')).toBe('https://search.example.net');
    expect(checkSearxngAddress('http://192.168.1.10:8080')).toBe('http://192.168.1.10:8080');
  });

  it('refuses other schemes, login details, queries and fragments', () => {
    expect(() => checkSearxngAddress('file:///etc/passwd')).toThrow('http:// or https://');
    expect(() => checkSearxngAddress('ftp://x.test')).toThrow('http:// or https://');
    expect(() => checkSearxngAddress('https://user:pw@x.test')).toThrow('user name');
    expect(() => checkSearxngAddress('https://x.test/?q=1')).toThrow('without a query');
    expect(() => checkSearxngAddress('not a url')).toThrow(SearxngError);
  });
});

describe('searxngSearch', () => {
  it('asks GET /search with format json and the time range, and maps the hits', async () => {
    // Yesterday: a fixed date fell outside the two-day window once the calendar passed it (28 Dec 2026).
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const fetchImpl = vi.fn(async (_u: string | URL | Request, _i?: RequestInit) =>
      json({
        results: [
          { url: 'https://a.test/x?utm_source=z', title: 'A', content: 'snip', publishedDate: `${yesterday}T10:00:00Z`, engines: ['google', 'bing'] },
          { url: 'javascript:alert(1)', title: 'bad' },
        ],
        unresponsive_engines: [['yahoo', 'timeout']],
      }),
    );
    const now = Date.now();
    const out = await searxngSearch('http://127.0.0.1:8888', { query: 'nextjs', numResults: 5, startDate: new Date(now - 2 * 86_400_000).toISOString().slice(0, 10), language: 'en' }, { fetchImpl });
    const called = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(called.pathname).toBe('/search');
    expect(called.searchParams.get('format')).toBe('json');
    expect(called.searchParams.get('time_range')).toBe('month');
    expect(called.searchParams.get('language')).toBe('en');
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ title: 'A', url: 'https://a.test/x?utm_source=z', published_date: yesterday, sources: ['SearXNG: google, bing'] });
    expect(out.notes).toEqual(['SearXNG: did not answer: yahoo (timeout).']);
  });

  it('drops results older than the start date, and applies domain filters itself', async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        results: [
          { url: 'https://keep.test/a', publishedDate: '2026-12-20' },
          { url: 'https://old.test/a', publishedDate: '2020-01-01' },
          { url: 'https://spam.test/a' },
        ],
      }),
    );
    const out = await searxngSearch('http://127.0.0.1:8888', { query: 'q', numResults: 5, startDate: '2026-01-01', excludeDomains: ['spam.test'] }, { fetchImpl });
    expect(out.results.map((r) => r.url)).toEqual(['https://keep.test/a']);
  });

  it('says plainly when the instance refuses the json format', async () => {
    const fetchImpl = vi.fn(async () => new Response('forbidden', { status: 403 }));
    await expect(searxngSearch('http://127.0.0.1:8888', { query: 'q', numResults: 3 }, { fetchImpl })).rejects.toThrow('refused the JSON format');
  });

  it('never follows a redirect', async () => {
    const fetchImpl = vi.fn(async () => json({ results: [] }));
    await searxngSearch('http://127.0.0.1:8888', { query: 'q', numResults: 3 }, { fetchImpl });
    const init = (fetchImpl.mock.calls as unknown as Array<[unknown, RequestInit]>)[0]![1];
    expect(init.redirect).toBe('error');
  });
});

describe('managed container through Docker', () => {
  const healthy = () => new Response('<html></html>', { status: 200 });

  it('says Docker is missing when the program is not installed', async () => {
    const { run } = fakeDocker([['version', MISSING]]);
    expect((await managedStatus({ run, configDir: dir })).state).toBe('docker_missing');
  });

  it('says Docker is not running when the daemon does not answer', async () => {
    const { run } = fakeDocker([['version', fail]]);
    expect((await managedStatus({ run })).state).toBe('daemon_down');
  });

  it('reports a missing image, a stopped container and a running one that answers', async () => {
    expect((await managedStatus({ run: fakeDocker([['version', ok('27')]]).run })).state).toBe('image_missing');
    const stopped = fakeDocker([['version', ok('27')], ['image inspect', ok('[]')], ['container inspect --format', ok('false')]]);
    expect((await managedStatus({ run: stopped.run })).state).toBe('stopped');
    const up = fakeDocker([['version', ok('27')], ['image inspect', ok('[]')], ['container inspect --format', ok('true')]]);
    expect((await managedStatus({ run: up.run, fetchImpl: vi.fn(async () => healthy()) })).state).toBe('running');
  });

  it('never pulls the image without the explicit download flag, and names its size', async () => {
    const { run, calls } = fakeDocker([['version', ok('27')]]);
    const out = await startManaged({ run, configDir: dir });
    expect(out.needsDownload).toBe(true);
    expect(out.status.imageMb).toBe(101);
    expect(calls.some((c) => c[0] === 'pull')).toBe(false);
  });

  it('pulls the pinned image only when told to, then runs it on 127.0.0.1 only with the hardening flags', async () => {
    const { run, calls } = fakeDocker([
      ['version', ok('27')],
      ['image inspect', fail], // missing before the pull
      ['pull', ok()],
      ['container inspect codoptic-searxng', fail],
      ['run', ok()],
      ['container inspect --format', ok('true')],
    ]);
    // After the pull the image should exist; simulate with a second answer set for image inspect.
    let imagePulled = false;
    const wrapped: DockerRun = async (args) => {
      if (args[0] === 'pull') imagePulled = true;
      if (args[0] === 'image' && imagePulled) return ok('[]');
      return run(args);
    };
    const out = await startManaged({ run: wrapped, download: true, configDir: dir, fetchImpl: vi.fn(async () => healthy()) });
    expect(out.needsDownload).toBe(false);
    expect(out.status.state).toBe('running');
    const pull = calls.find((c) => c[0] === 'pull')!;
    expect(pull).toEqual(['pull', SEARXNG_IMAGE]);
    const runArgs = calls.find((c) => c[0] === 'run')!;
    expect(runArgs).toContain('127.0.0.1:8888:8080');
    expect(runArgs).toContain(SEARXNG_IMAGE);
    expect(runArgs[runArgs.indexOf('--restart') + 1]).toBe('unless-stopped');
    expect(runArgs.filter((a, i) => runArgs[i - 1] === '--cap-drop')).toEqual(['ALL']);
    expect(runArgs.filter((a, i) => runArgs[i - 1] === '--cap-add')).toEqual(['CHOWN', 'DAC_OVERRIDE', 'SETGID', 'SETUID']);
    expect(runArgs).not.toContain('--privileged');
    expect(runArgs.join(' ')).not.toMatch(/0\.0\.0\.0|-p 8888:/);
  });

  it('starts an existing stopped container instead of creating another', async () => {
    const { run, calls } = fakeDocker([
      ['version', ok('27')],
      ['image inspect', ok('[]')],
      ['container inspect --format', ok('false')],
      ['container inspect codoptic-searxng', ok('[]')],
      ['start', ok()],
    ]);
    let started = false;
    const wrapped: DockerRun = async (args) => {
      if (args[0] === 'start') started = true;
      if (args[0] === 'container' && args[1] === 'inspect' && args[2] === '--format') return started ? ok('true') : ok('false');
      return run(args);
    };
    await startManaged({ run: wrapped, configDir: dir, fetchImpl: vi.fn(async () => healthy()) });
    expect(calls.some((c) => c[0] === 'run')).toBe(false);
    expect(calls.some((c) => c[0] === 'start' && c[1] === SEARXNG_CONTAINER)).toBe(true);
  });

  it('stops the container by name through an argument list', async () => {
    const { run, calls } = fakeDocker([['version', ok('27')], ['image inspect', ok('[]')], ['container inspect --format', ok('false')], ['stop', ok()]]);
    await stopManaged({ run });
    expect(calls).toContainEqual(['stop', SEARXNG_CONTAINER]);
  });

  it('writes settings.yml once, with a secret of its own and the json format on', async () => {
    await ensureSearxngConfig(dir);
    const first = await readFile(path.join(dir, 'settings.yml'), 'utf8');
    expect(first).toContain('use_default_settings: true');
    expect(first).toContain('limiter: false');
    expect(first).toContain('image_proxy: false');
    expect(first).toMatch(/secret_key: "[0-9a-f]{64}"/);
    expect(first).toContain('- json');
    await ensureSearxngConfig(dir);
    expect(await readFile(path.join(dir, 'settings.yml'), 'utf8')).toBe(first);
  });

  it('builds the managed address from the port only', () => {
    expect(managedAddress()).toBe('http://127.0.0.1:8888');
  });
});
