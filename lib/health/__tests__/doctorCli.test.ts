// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildReport, type HealthReport, type HealthResult } from '../types';
import { checkApiToken, checkServer, findApiToken, parseDoctorArgs, runDoctor, type DoctorDeps } from '../doctorCli';

const PLANTED_TOKEN = 'TESTTOKEN_0123456789_abcdef';
const PLANTED_KEY = 'sk-fr-PLANTEDKEY0123456789abcdef';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'codoptic-doctor-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

function okChecks(extra: HealthResult[] = []): (models: boolean) => Promise<HealthReport> {
  return async () => buildReport([{ id: 'node', name: 'Node.js version', status: 'ok', found: 'Node 24. Fine.', fix: null }, ...extra]);
}

/** A fetch that answers the server probe the way a running server with this token would. */
function fetchAnswering(status: number): typeof fetch {
  return (async () => new Response(JSON.stringify({ runs: [] }), { status })) as unknown as typeof fetch;
}

function deps(overrides: Partial<DoctorDeps> = {}): DoctorDeps & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    env: {},
    cwd: folder,
    checkoutRoot: folder,
    fetch: fetchAnswering(200),
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    runChecks: okChecks(),
    serverBaseUrl: 'http://127.0.0.1:9',
    out,
    err,
    ...overrides,
  };
}

describe('codoptic doctor arguments', () => {
  it('reads --json, --no-models and --help, and refuses anything else', () => {
    expect(parseDoctorArgs([])).toEqual({ ok: true, json: false, models: true });
    expect(parseDoctorArgs(['--json', '--no-models'])).toEqual({ ok: true, json: true, models: false });
    expect(parseDoctorArgs(['--help'])).toEqual({ ok: false, help: true });
    expect(parseDoctorArgs(['--bogus']).ok).toBe(false);
  });
});

describe('API token check', () => {
  it('finds a token in the environment, then in a token file, and says which, never the value', async () => {
    expect(findApiToken({ CODOPTIC_API_TOKEN: PLANTED_TOKEN }, folder, folder)).toEqual({ source: 'env', token: PLANTED_TOKEN });
    expect(findApiToken({}, folder, folder).source).toBe('none');
    await mkdir(path.join(folder, '.codoptic-cache'));
    await writeFile(path.join(folder, '.codoptic-cache', 'api-token'), `${PLANTED_TOKEN}\n`);
    expect(findApiToken({}, folder, folder)).toEqual({ source: 'file', token: PLANTED_TOKEN });
    const result = checkApiToken({ source: 'file' });
    expect(result.status).toBe('ok');
    expect(result.found).not.toContain(PLANTED_TOKEN);
  });

  it('exits 1 and names the token when the token file is missing, and never prints a value', async () => {
    const run = deps({ env: {} });
    expect(await runDoctor([], run)).toBe(1);
    const text = run.out.join('');
    expect(text).toMatch(/FAILED .*API token/s);
    expect(text).toContain('No API token was found');
  });
});

describe('server check', () => {
  it('passes when the server answers and accepts the token', async () => {
    expect((await checkServer('http://127.0.0.1:9', PLANTED_TOKEN, fetchAnswering(200))).status).toBe('ok');
  });

  it('says no token was sent when none was found, rather than calling the server a refuser', async () => {
    const result = await checkServer('http://127.0.0.1:9', '', fetchAnswering(401));
    expect(result.status).toBe('failed');
    expect(result.found).toContain('no API token was sent');
  });

  it('fails when the token is refused', async () => {
    const result = await checkServer('http://127.0.0.1:9', PLANTED_TOKEN, fetchAnswering(401));
    expect(result.status).toBe('failed');
    expect(result.found).toContain('refused the API token');
    expect(JSON.stringify(result)).not.toContain(PLANTED_TOKEN);
  });

  it('fails with a start-up fix when no server answers', async () => {
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const result = await checkServer('http://127.0.0.1:9', PLANTED_TOKEN, down);
    expect(result.status).toBe('failed');
    expect(result.fix).toContain('npm run dev');
  });
});

describe('runDoctor: the model providers are asked of the running server', () => {
  /** A server that accepts the token, answers the health route with one provider that has its key, and records each request. */
  function serverWithProvider(seen: string[]): typeof fetch {
    return (async (url: string | URL | Request, init?: RequestInit) => {
      const pathname = new URL(String(url)).pathname;
      seen.push(`${init?.method ?? 'GET'} ${pathname}`);
      if (pathname === '/api/health') {
        return new Response(JSON.stringify({ results: [{ id: 'provider:freerouter', name: 'FreeRouter model', status: 'ok', found: 'The model answered.', fix: null }], overall: 'ok' }), { status: 200 });
      }
      return new Response(JSON.stringify({ runs: [] }), { status: 200 });
    }) as unknown as typeof fetch;
  }
  const noKeyHere = () => buildReport([{ id: 'providers', name: 'Model providers', status: 'warning', found: 'No model provider has a key set in this check.', fix: null }]);

  it('reports the providers the server holds keys for, not the empty list of the shell it runs in', async () => {
    const seen: string[] = [];
    const run = deps({ env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN }, fetch: serverWithProvider(seen), runChecks: async () => noKeyHere() });
    expect(await runDoctor(['--json'], run)).toBe(0);
    const report = JSON.parse(run.out.join('')) as HealthReport;
    expect(report.results.map((result) => result.id)).toContain('provider:freerouter');
    expect(report.results.map((result) => result.id)).not.toContain('providers');
    expect(seen).toContain('POST /api/health');
  });

  it('asks no model anything with --no-models, server or not', async () => {
    const seen: string[] = [];
    const run = deps({ env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN }, fetch: serverWithProvider(seen), runChecks: async () => noKeyHere() });
    await runDoctor(['--no-models'], run);
    expect(seen.some((line) => line.startsWith('POST'))).toBe(false);
  });
});

describe('runDoctor', () => {
  it('exits 0 when every check passes, and prints a line per check', async () => {
    const run = deps({ env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN } });
    expect(await runDoctor([], run)).toBe(0);
    const text = run.out.join('');
    expect(text).toContain('[ok     ] Node.js version');
    expect(text).toContain('All checks passed.');
  });

  it('exits 1 when the server refuses the token, and the output does not hold the token', async () => {
    const run = deps({ env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN }, fetch: fetchAnswering(403) });
    expect(await runDoctor([], run)).toBe(1);
    expect(run.out.join('')).not.toContain(PLANTED_TOKEN);
  });

  it('leaves the model checks out with --no-models, and says so', async () => {
    const asked: boolean[] = [];
    const run = deps({
      env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN },
      runChecks: async (models) => {
        asked.push(models);
        return buildReport([{ id: 'providers', name: 'Model providers', status: 'warning', found: 'The model checks were left out (--no-models).', fix: null }]);
      },
    });
    expect(await runDoctor(['--no-models'], run)).toBe(0);
    expect(asked).toEqual([false]);
    expect(run.out.join('')).toContain('left out (--no-models)');
  });

  it('prints JSON with the same results and an overall status when asked', async () => {
    const run = deps({ env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN } });
    expect(await runDoctor(['--json'], run)).toBe(0);
    const report = JSON.parse(run.out.join('')) as HealthReport;
    expect(report.overall).toBe('ok');
    expect(report.results.map((result) => result.id)).toEqual(['node', 'token', 'server']);
  });

  it('scrubs a key that a check put in its own words, before anything is printed', async () => {
    const run = deps({
      env: { CODOPTIC_API_TOKEN: PLANTED_TOKEN },
      runChecks: okChecks([{ id: 'providers', name: 'Model providers', status: 'warning', found: `The provider said ${PLANTED_KEY} is not valid.`, fix: null }]),
    });
    await runDoctor([], run);
    expect(run.out.join('')).not.toContain(PLANTED_KEY);
    expect(run.out.join('')).toContain('[REDACTED]');
  });

  it('exits 2 for an unknown option, and prints its help for --help', async () => {
    const bad = deps();
    expect(await runDoctor(['--nope'], bad)).toBe(2);
    expect(bad.err.join('')).toContain('Unknown option');
    const help = deps();
    expect(await runDoctor(['--help'], help)).toBe(0);
    expect(help.out.join('')).toContain('--no-models');
  });
});
