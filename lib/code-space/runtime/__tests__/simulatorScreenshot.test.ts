import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { AutonomyLevel } from '@/lib/code-space/domain';

const PNG_HEX = '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082';

let dir: string;
let fake: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'sim-shot-'));
  fake = path.join(dir, 'xcrun');
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('CODOPTIC_XCRUN', fake);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function makeContext(autonomy: AutonomyLevel = 'full_access_local'): CodeAgentContext {
  return {
    root: dir,
    runId: 'run-sim',
    projectId: 'proj-sim',
    sessionId: 'sess-sim',
    autonomy,
    emit: () => {},
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

const call = (): ToolCall => ({ id: 'sim-1', name: 'simulator_screenshot', input: {} });

describe('simulator_screenshot', () => {
  it('saves a picture of the booted Simulator and does not tap', async () => {
    await writeFile(fake, `#!/bin/sh\nfor arg in "$@"; do last="$arg"; done\npython3 -c "import pathlib,sys; pathlib.Path(sys.argv[1]).write_bytes(bytes.fromhex('${PNG_HEX}'))" "$last"\n`);
    await chmod(fake, 0o755);
    const result = await new ToolExecutor().execute(call(), makeContext());
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/iOS Simulator/);
    expect(result.content).not.toMatch(/\btap\b|\bclick\b/i);
  });

  it('says so when no Simulator is booted', async () => {
    await writeFile(fake, '#!/bin/sh\necho "No devices are booted." >&2\nexit 1\n');
    await chmod(fake, 0o755);
    const result = await new ToolExecutor().execute(call(), makeContext());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/No iOS Simulator is booted/);
  });
});
