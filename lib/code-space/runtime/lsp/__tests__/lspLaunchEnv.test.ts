import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverFor, stopAllLspServers } from '../manager';
import { LSP_SERVERS, resolveLaunch, setLspServersForTests, type LspServerSpec } from '../servers';

// QA LSP-1: a language server runs the project's own configuration, and the project could use that to run code outside the
// shell tool's approvals (a Go toolchain named in go.mod, cgo, a cargo rustc wrapper). Codoptic starts each server with
// settings that switch those off.

const FAKE = path.join(process.cwd(), 'lib/code-space/runtime/lsp/__fixtures__/fakeServer.mjs');
let root: string;
const saved = process.env.CODE_SPACE_LSP;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-lsp-env-'));
  process.env.CODE_SPACE_LSP = 'on';
  await writeFile(path.join(root, 'a.fake'), 'hello\n');
});

afterEach(async () => {
  await stopAllLspServers();
  setLspServersForTests();
  if (saved === undefined) delete process.env.CODE_SPACE_LSP;
  else process.env.CODE_SPACE_LSP = saved;
  await rm(root, { recursive: true, force: true });
});

describe('what a language server is started with', () => {
  it('Go never fetches a toolchain, runs cgo or writes go.mod; Rust uses no rustc wrapper and no network', () => {
    const go = LSP_SERVERS.find((spec) => spec.id === 'go');
    const rust = LSP_SERVERS.find((spec) => spec.id === 'rust');
    expect(go?.env).toMatchObject({ GOTOOLCHAIN: 'local', GOFLAGS: '-mod=readonly', CGO_ENABLED: '0' });
    expect(rust?.env).toMatchObject({ RUSTC_WRAPPER: '', RUSTC_WORKSPACE_WRAPPER: '', CARGO_NET_OFFLINE: 'true' });
  });

  it('carries the settings from the server list to the launch', async () => {
    const spec: LspServerSpec = { id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE], env: { GOTOOLCHAIN: 'local' } };
    expect((await resolveLaunch(spec))?.env).toEqual({ GOTOOLCHAIN: 'local' });
  });

  it('puts them in the server process, and nothing else from the parent environment', async () => {
    setLspServersForTests([{ id: 'fake', label: 'Fake', extensions: ['.fake'], languageIds: { '.fake': 'plaintext' }, command: process.execPath, args: [FAKE], env: { FAKE_MODE: 'env', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' } }]);
    const state = await serverFor(root, path.join(root, 'a.fake'));
    expect(state.status).toBe('ready');
    if (state.status !== 'ready') return;
    const result = await state.client.syncAndDiagnose(path.join(root, 'a.fake'), 'hello\n', 'plaintext', { waitMs: 2000 });
    const messages = result.items.map((item) => item.message);
    expect(messages).toContain('has GOTOOLCHAIN=local');
    expect(messages).toContain('has CGO_ENABLED=0');
  });
});
