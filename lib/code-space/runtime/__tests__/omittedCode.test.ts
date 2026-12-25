import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findOmittedCodeLine, isPlaceholderLine } from '@/lib/code-space/agent/omittedCode';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

// A model that writes "// ... rest unchanged" in place of code deletes that code; the edit and the new file are refused
// before they reach disk, and the refusal names the line.

describe('placeholder lines', () => {
  it('recognise an ellipsis comment that only has filler words', () => {
    for (const line of ['// ... rest of the code unchanged', '  // ...existing code...', '# ... rest of file', '// …', '// ...', '-- ... rest unchanged', '<!-- ... existing content ... -->']) {
      expect(isPlaceholderLine(line), line).toBe(true);
    }
  });

  it('leave real comments that happen to contain an ellipsis', () => {
    for (const line of ['// ... loads the config from disk', '// TODO: ... handle empty input', '// Returns ... the sum', 'const spread = [...xs];']) {
      expect(isPlaceholderLine(line), line).toBe(false);
    }
  });

  it('only count a placeholder the change introduces, and only where the file lost code', () => {
    const before = 'function a() {\n  return 1;\n}\n// ... rest unchanged\n';
    // Pre-existing placeholder comment, nothing lost: not the change's fault.
    expect(findOmittedCodeLine('a.ts', before, before)).toBeUndefined();
    // New placeholder that replaces a removed function: refused, with its line.
    const after = 'function a() {\n  // ... rest unchanged\n}\n';
    expect(findOmittedCodeLine('a.ts', after, before)).toEqual({ line: 2, text: '// ... rest unchanged' });
  });

  it('a new file with a placeholder is refused; non-code files are not checked', () => {
    expect(findOmittedCodeLine('new.ts', 'export const a = 1;\n// ... existing code ...\n')).toEqual({ line: 2, text: '// ... existing code ...' });
    expect(findOmittedCodeLine('notes.md', '// ... rest unchanged\n')).toBeUndefined();
  });

  it('finds no placeholder in the real source of this repository (few false alarms)', async () => {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const hit = findOmittedCodeLine(full, await readFile(full, 'utf8'));
          if (hit) found.push(`${full}:${hit.line}`);
        }
      }
    };
    await walk(path.join(process.cwd(), 'lib', 'code-space'));
    expect(found).toEqual([]);
  });
});

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'omit-'));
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

describe('edit_file and create_files refuse a placeholder before writing', () => {
  it('an edit that replaces lines with a placeholder is refused and the file is left as it was', async () => {
    const original = 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n';
    await writeFile(path.join(tmpDir, 'src.ts'), original, 'utf8');
    const result = await new ToolExecutor().execute({
      id: 'e1',
      name: 'edit_file',
      input: { edits: [{ path: 'src.ts', search: 'function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}', replace: 'function a() {\n  return 1;\n}\n// ... rest unchanged', reason: 'Keep a' }] },
    }, makeContext());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/line 4 of src\.ts is a placeholder .*\/\/ \.\.\. rest unchanged/);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(original);
  });

  it('a new file with a placeholder is refused and not created', async () => {
    const result = await new ToolExecutor().execute({
      id: 'c1',
      name: 'create_files',
      input: { files: [{ path: 'new.ts', content: 'export const a = 1;\n// ... existing code ...\n', reason: 'New module' }] },
    }, makeContext());
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/line 2 of new\.ts is a placeholder/);
    await expect(stat(path.join(tmpDir, 'new.ts'))).rejects.toThrow();
  });
});
