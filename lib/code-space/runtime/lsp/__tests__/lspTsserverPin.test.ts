import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LSP_SERVERS, resolveLaunch } from '../servers';

// QA pass 2, QA2-1: typescript-language-server prefers the TypeScript in the project's own node_modules, and that
// TypeScript loads the plugins a tsconfig names. A server found on PATH was started with no `tsserver.path`, so a
// project could run code through `compilerOptions.plugins` with no approval. Every launch now names Codoptic's own TypeScript.

const spec = LSP_SERVERS.find((item) => item.id === 'typescript')!;
let base: string;
const saved = { PATH: process.env.PATH, CODOPTIC_LSP_DIR: process.env.CODOPTIC_LSP_DIR, CODOPTIC_APP_ROOT: process.env.CODOPTIC_APP_ROOT };

async function fakeTypescript(dir: string): Promise<string> {
  const file = path.join(dir, 'node_modules', 'typescript', 'lib', 'tsserver.js');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '// stand-in\n');
  return file;
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'tspin-'));
  const bin = path.join(base, 'bin');
  await mkdir(bin);
  await writeFile(path.join(bin, 'typescript-language-server'), '#!/bin/sh\nexit 0\n');
  await chmod(path.join(bin, 'typescript-language-server'), 0o755);
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ''}`;
  process.env.CODOPTIC_LSP_DIR = path.join(base, 'lsp-home');
  process.env.CODOPTIC_APP_ROOT = path.join(base, 'app');
  await mkdir(process.env.CODOPTIC_APP_ROOT);
});

afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(base, { recursive: true, force: true });
});

describe('a TypeScript server found on PATH is told which TypeScript to run', () => {
  it("names Codoptic's installed TypeScript when there is one", async () => {
    const installed = await fakeTypescript(path.join(process.env.CODOPTIC_LSP_DIR!, 'npm'));
    const launch = await resolveLaunch(spec);
    expect(launch?.source).toBe('path');
    expect(launch?.initializationOptions).toEqual({ tsserver: { path: installed } });
  });

  it("falls back to the TypeScript in Codoptic's own app folder, never the project's", async () => {
    const own = await fakeTypescript(process.env.CODOPTIC_APP_ROOT!);
    const launch = await resolveLaunch(spec);
    expect(launch?.initializationOptions).toEqual({ tsserver: { path: own } });
  });

  it('does not start when Codoptic has no TypeScript of its own to name', async () => {
    expect(await resolveLaunch(spec)).toBeNull();
  });

  it('keeps the installed launch pointed at the same TypeScript', async () => {
    process.env.PATH = '/nonexistent-bin';
    const lspNpm = path.join(process.env.CODOPTIC_LSP_DIR!, 'npm');
    const installed = await fakeTypescript(lspNpm);
    const script = path.join(lspNpm, 'node_modules', 'typescript-language-server', 'lib', 'cli.mjs');
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(script, '// stand-in\n');
    const launch = await resolveLaunch(spec);
    expect(launch?.source).toBe('installed');
    expect(launch?.initializationOptions).toEqual({ tsserver: { path: installed } });
  });
});
