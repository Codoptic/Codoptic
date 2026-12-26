import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { PublicError, toPublicError } from '../publicErrors';
import { activeRunCount, releaseRunSlot, tryReserveRunSlot } from '../runCapacity';
import { isRealPathInside } from '../filePaths';
import { AgentRuntimeRequestSchema } from '../agentRuntime';
import { GET as getAsset } from '@/app/api/code-space/assets/route';

describe('readJsonBody (audit API-7)', () => {
  it('refuses a declared body over the limit before reading it', async () => {
    const req = new Request('http://x/', { method: 'POST', body: 'x'.repeat(BODY_LIMITS.small + 1) });
    const result = await readJsonBody(req, BODY_LIMITS.small);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it('refuses an undeclared body that grows past the limit', async () => {
    const chunk = new Uint8Array(1024).fill(97);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    const req = new Request('http://x/', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    const result = await readJsonBody(req, 4 * 1024);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it('parses valid JSON and reads empty or malformed bodies as null, as before', async () => {
    expect(await readJsonBody(new Request('http://x/', { method: 'POST', body: '{"a":1}' }), 1024)).toEqual({ ok: true, value: { a: 1 } });
    expect(await readJsonBody(new Request('http://x/', { method: 'POST', body: '   ' }), 1024)).toEqual({ ok: true, value: null });
    expect(await readJsonBody(new Request('http://x/', { method: 'POST', body: '{nope' }), 1024)).toEqual({ ok: true, value: null });
  });
});

describe('toPublicError (audit API-8)', () => {
  it('maps a file error to a fixed message with no path', () => {
    const error = Object.assign(new Error("ENOENT: no such file or directory, open '/Users/someone/secret/project/a.ts'"), { code: 'ENOENT' });
    const result = toPublicError(error);
    expect(result).toEqual({ status: 404, message: 'Not found.' });
    expect(result.message).not.toContain('/Users/');
  });

  it('answers any other error with a generic message', () => {
    const result = toPublicError(new Error('boom at /Users/someone/project/file.ts'));
    expect(result).toEqual({ status: 500, message: 'The file operation failed.' });
  });

  it('passes through a deliberately public error', () => {
    expect(toPublicError(new PublicError('Project not found', 404))).toEqual({ status: 404, message: 'Project not found' });
  });
});

describe('run capacity (audit API-6)', () => {
  const previous = process.env.CODE_SPACE_MAX_ACTIVE_RUNS;
  beforeEach(() => {
    delete process.env.CODE_SPACE_MAX_ACTIVE_RUNS;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODE_SPACE_MAX_ACTIVE_RUNS;
    else process.env.CODE_SPACE_MAX_ACTIVE_RUNS = previous;
    for (const id of ['cap-1', 'cap-2', 'cap-3', 'cap-4', 'cap-5']) releaseRunSlot(id);
  });

  it('refuses a run beyond the cap and frees the slot when a run ends', () => {
    process.env.CODE_SPACE_MAX_ACTIVE_RUNS = '2';
    expect(tryReserveRunSlot('cap-1').ok).toBe(true);
    expect(tryReserveRunSlot('cap-2').ok).toBe(true);
    expect(tryReserveRunSlot('cap-3')).toEqual({ ok: false, active: 2, limit: 2 });
    expect(tryReserveRunSlot('cap-1').ok).toBe(true); // the same run does not take a second slot
    releaseRunSlot('cap-1');
    expect(activeRunCount()).toBe(1);
    expect(tryReserveRunSlot('cap-3').ok).toBe(true);
  });

  it('has no limit unless a valid one is set', () => {
    for (const setting of [undefined, 'lots', '0']) {
      if (setting === undefined) delete process.env.CODE_SPACE_MAX_ACTIVE_RUNS;
      else process.env.CODE_SPACE_MAX_ACTIVE_RUNS = setting;
      for (let i = 1; i <= 80; i += 1) expect(tryReserveRunSlot(`free-${setting}-${i}`).ok).toBe(true);
    }
  });
});

describe('changes a run may make', () => {
  const base = { projectRoot: '/tmp/some/project', projectName: 'p', sessionId: 's1', messages: [{ role: 'user', content: 'hi' }] };
  it('has no limit unless the caller sets one, and still reads a request from an older page', () => {
    expect(AgentRuntimeRequestSchema.parse({ ...base, toolBudget: 50 }).maxToolCalls).toBeUndefined();
    expect(AgentRuntimeRequestSchema.parse({ ...base, maxToolCalls: 5_000 }).maxToolCalls).toBe(5_000);
  });
});

describe('symlinks and assets (audit API-9)', () => {
  let project: string;
  let outside: string;
  beforeEach(async () => {
    // The path guard refuses /var and similar system folders, so the project lives in the repo's cache folder.
    const cacheRoot = path.join(process.cwd(), '.codoptic-cache', 'api-audit-tests');
    await mkdir(cacheRoot, { recursive: true });
    project = await mkdtemp(path.join(cacheRoot, 'project-'));
    outside = await mkdtemp(path.join(os.tmpdir(), 'api-audit-outside-'));
    await mkdir(path.join(project, 'assets'), { recursive: true });
    await writeFile(path.join(project, 'assets', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await writeFile(path.join(outside, 'secret.png'), 'not really a png');
  });
  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('isRealPathInside refuses a symlink that leaves the project', async () => {
    await symlink(outside, path.join(project, 'escape'));
    expect(await isRealPathInside(project, path.join(project, 'escape', 'secret.png'))).toBe(false);
    expect(await isRealPathInside(project, path.join(project, 'assets', 'logo.svg'))).toBe(true);
  });

  it('serves an SVG asset with a sandboxing content security policy', async () => {
    const response = await getAsset(
      new Request(`http://localhost/api/code-space/assets?rootPath=${encodeURIComponent(project)}&path=${encodeURIComponent('assets/logo.svg')}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
  });

  it('refuses an image reached through a symlink that leaves the project', async () => {
    await symlink(path.join(outside, 'secret.png'), path.join(project, 'assets', 'link.png'));
    const response = await getAsset(
      new Request(`http://localhost/api/code-space/assets?rootPath=${encodeURIComponent(project)}&path=${encodeURIComponent('assets/link.png')}`),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Path resolves outside the project root (symlink).' });
  });
});

describe('API routes do not return raw error messages (audit API-8)', () => {
  it('uses toPublicError or publicErrorResponse instead of sending error.message to the client', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const offenders: string[] = [];
    async function walk(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name === 'route.ts') {
          const source = await readFile(full, 'utf8');
          if (/instanceof Error \? (?:error|err)\.message : String\((?:error|err)\)/.test(source)) offenders.push(path.relative(process.cwd(), full));
        }
      }
    }
    await walk(path.join(process.cwd(), 'app', 'api'));
    expect(offenders).toEqual([]);
  });
});

describe('every API route reads its body with a limit', () => {
  it('never calls req.json(), which buffers a body of any size', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const root = path.join(process.cwd(), 'app', 'api');
    const offenders: string[] = [];
    for (const entry of await readdir(root, { recursive: true })) {
      if (!entry.endsWith('route.ts')) continue;
      if (/\breq(?:uest)?\.(?:json|text|formData|arrayBuffer)\(\)/.test(await readFile(path.join(root, entry), 'utf8'))) offenders.push(entry);
    }
    expect(offenders).toEqual([]);
  });
});

describe('an error a person reads keeps its words and loses paths and keys', () => {
  it('redacts the server path', async () => {
    const { clientMessage } = await import('@/lib/code-space/runtime/publicErrors');
    expect(clientMessage(new Error("ENOENT: no such file, open '/Users/someone/app/.env'"))).toBe("ENOENT: no such file, open '<path>'");
    expect(clientMessage('401 from https://host.example/var/v1: invalid key')).toContain('https://host.example/var/v1');
  });
});
