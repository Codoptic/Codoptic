import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findStandInEdit } from '@/lib/code-space/agent/omittedCode';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

// A model that writes a comment in place of code it did not write out deletes that code. The shape of the change decides:
// many lines go, and a new comment line stands where they were. Honest deletions and honest comments still pass.

const FUNCTIONS = 'function a() {\n  return 1;\n}\nfunction b() {\n  const x = 1;\n  const y = 2;\n  const z = 3;\n  return x + y + z;\n}\n';

describe('a comment that stands in for removed code', () => {
  it('is found when a block of lines is replaced by a comment, and the lost lines are named', () => {
    const after = 'function a() {\n  return 1;\n}\n// ... rest unchanged\n';
    const hit = findStandInEdit('a.ts', after, FUNCTIONS);
    expect(hit?.line).toBe(4);
    expect(hit?.comment).toBe('// ... rest unchanged');
    expect(hit?.lost).toEqual(['function b() {', '  const x = 1;', '  const y = 2;', '  const z = 3;', '  return x + y + z;', '}']);
  });

  it('is found in a Python file, where the comment marker is #', () => {
    const before = 'def a():\n    return 1\n\ndef b():\n    x = 1\n    y = 2\n    z = 3\n    return x + y + z\n';
    const after = 'def a():\n    return 1\n\n# rest of the code unchanged\n';
    expect(findStandInEdit('m.py', after, before)?.line).toBe(4);
  });
});

describe('changes that are honest and must pass', () => {
  it('a plain deletion of many lines, with no comment, passes', () => {
    expect(findStandInEdit('a.ts', 'function a() {\n  return 1;\n}\n', FUNCTIONS)).toBeUndefined();
  });

  it('a comment that replaces one removed line passes', () => {
    const before = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';
    expect(findStandInEdit('a.ts', 'const a = 1;\n// b is set elsewhere now\nconst c = 3;\n', before)).toBeUndefined();
  });

  it('a comment added where code grows passes', () => {
    const before = 'const a = 1;\n';
    const after = '// the config value\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst e = 5;\n';
    expect(findStandInEdit('a.ts', after, before)).toBeUndefined();
  });

  it('a comment that was already in the old text passes', () => {
    const before = 'function a() {\n  return 1;\n}\n// end of helpers\nfunction b() {\n  const x = 1;\n  const y = 2;\n  const z = 3;\n}\n';
    const after = 'function a() {\n  return 1;\n}\n// end of helpers\n';
    expect(findStandInEdit('a.ts', after, before)).toBeUndefined();
  });

  it('a block removed here and a comment added somewhere else passes: the comment is not where the lines were', () => {
    const before = 'const keep = 1;\nfunction b() {\n  const x = 1;\n  const y = 2;\n  const z = 3;\n  return x + y + z;\n}\nconst tail = 9;\nconst more = 8;\n';
    const after = '// the constants below are set by the loader\nconst keep = 1;\nconst tail = 9;\nconst more = 8;\n';
    expect(findStandInEdit('a.ts', after, before)).toBeUndefined();
  });

  it('a CSS file is not read this way, so a selector such as #header is not a comment', () => {
    const before = 'a { color: red; }\n#header {\n  height: 4px;\n  margin: 0;\n  padding: 0;\n  top: 0;\n}\n';
    const after = 'a { color: red; }\n#header {}\n';
    expect(findStandInEdit('site.css', after, before)).toBeUndefined();
  });

  it('a file that is new has nothing to lose', () => {
    expect(findStandInEdit('new.ts', 'export const a = 1;\n// ... existing code ...\n')).toBeUndefined();
  });
});

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-omit-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  const events: AgentSSEEvent[] = [];
  return {
    root: tmpDir,
    runId: 'run-omit',
    projectId: 'proj-omit',
    sessionId: 'sess-omit',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

const replaceB = (replace: string) => ({
  id: 'e1',
  name: 'edit_file',
  input: { edits: [{ path: 'src.ts', search: FUNCTIONS.replace(/\n$/, ''), replace, reason: 'Change b' }] },
});

describe('edit_file refuses a stand-in comment, names the lines it would lose, and applies the same change when it is meant', () => {
  it('refuses the stand-in, leaves the file as it was, and lists the lost lines', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), FUNCTIONS, 'utf8');
    const executor = new ToolExecutor();
    const result = await executor.execute(replaceB('function a() {\n  return 1;\n}\n// ... rest unchanged'), makeContext());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/line 4 of src\.ts is a comment/);
    expect(result.content).toContain('  const x = 1;');
    expect(result.content).toContain('  return x + y + z;');
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(FUNCTIONS);
  });

  it('applies the same change when it is sent again unchanged, so an honest deletion with a comment can go through', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), FUNCTIONS, 'utf8');
    const executor = new ToolExecutor();
    const ctx = makeContext();
    const change = replaceB('function a() {\n  return 1;\n}\n// b moved to the loader');
    expect((await executor.execute(change, ctx)).isError).toBe(true);
    const again = await executor.execute(change, ctx);
    expect(again.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('function a() {\n  return 1;\n}\n// b moved to the loader\n');
  });

  it('a create_files that replaces a file with a stand-in is refused too, and the file is untouched', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), FUNCTIONS, 'utf8');
    const ctx = makeContext();
    ctx.readFiles.add('src.ts');
    const result = await new ToolExecutor().execute({
      id: 'c1',
      name: 'create_files',
      input: { files: [{ path: 'src.ts', content: 'function a() {\n  return 1;\n}\n// ... existing code ...\n', reason: 'Rewrite' }] },
    }, ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/is a comment/);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(FUNCTIONS);
  });

  it('a plain deletion of the same block goes through at once', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), FUNCTIONS, 'utf8');
    const result = await new ToolExecutor().execute(replaceB('function a() {\n  return 1;\n}'), makeContext());
    expect(result.isError).toBeFalsy();
    await expect(stat(path.join(tmpDir, 'src.ts'))).resolves.toBeDefined();
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('function a() {\n  return 1;\n}\n');
  });
});
