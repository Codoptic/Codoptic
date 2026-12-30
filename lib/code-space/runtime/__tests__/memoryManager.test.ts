import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMemoryProposal, formatMemoryContext, MemoryManager, normalizeMemoryPath, PROJECT_MEMORY_DIR } from '../memoryManager';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-memory-manager-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('MemoryManager', () => {
  it('lists and ranks relevant project memories under /memories', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'user-preferences.md'), '# Preferences\nPrefer small patches.\napi_key=secret-value\n', 'utf8');
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'research-notes.md'), '# Research\nSubagent delegation notes.\n', 'utf8');
    await writeFile(path.join(tmpDir, 'outside.md'), '# Outside\nDo not load.\n', 'utf8');

    const manager = new MemoryManager();
    const context = await manager.collectRelevant(tmpDir, 'review subagent delegation workflow', 2);

    expect(context.entries.map((entry) => entry.path)).toContain('memories/research-notes.md');
    expect(context.entries.every((entry) => entry.path.startsWith('memories/'))).toBe(true);
    expect(context.entries.map((entry) => entry.content).join('\n')).not.toContain('secret-value');
  });

  it('ranks a memory that matches the request above recommended files that do not', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    for (const file of ['user-preferences.md', 'project-context.md', 'research-notes.md', 'decisions.md']) {
      await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, file), '# Notes\nGeneral notes.\n', 'utf8');
    }
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'ledger-notes.md'), '# Billing\nInvoices use the billing ledger.\n', 'utf8');

    const context = await new MemoryManager().collectRelevant(tmpDir, 'fix the billing totals', 4);

    expect(context.entries.map((entry) => entry.path)).toContain('memories/ledger-notes.md');
    expect(context.entries[0]!.path).toBe('memories/ledger-notes.md');
  });

  it('still fills the places with recommended files when nothing matches', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    for (const file of ['user-preferences.md', 'project-context.md', 'research-notes.md', 'decisions.md']) {
      await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, file), '# Notes\nGeneral notes.\n', 'utf8');
    }
    const context = await new MemoryManager().collectRelevant(tmpDir, 'zebra', 4);
    expect(context.entries.map((entry) => entry.path).sort()).toEqual(['memories/decisions.md', 'memories/project-context.md', 'memories/research-notes.md', 'memories/user-preferences.md']);
  });

  it('normalizes memory paths and rejects traversal or unsupported files', () => {
    expect(normalizeMemoryPath('decisions.md')).toBe('memories/decisions.md');
    expect(normalizeMemoryPath('memories/project-context.md')).toBe('memories/project-context.md');
    expect(normalizeMemoryPath('../secrets.md')).toBe('');
    expect(normalizeMemoryPath('/tmp/secrets.md')).toBe('');
    expect(normalizeMemoryPath('memories/blob.bin')).toBe('');
  });

  it('cites memory paths and only writes on explicit apply', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'research-notes.md'), '# Research\nCite this file.\n', 'utf8');
    const context = await new MemoryManager().collectRelevant(tmpDir, 'research notes', 2);
    const rendered = formatMemoryContext(context);
    expect(rendered).toContain('memories/research-notes.md');
    const written = await applyMemoryProposal(tmpDir, { path: 'memories/decisions.md', content: '# Decision\nKeep small diffs.\n' });
    expect(written).toBe('memories/decisions.md');
  });

  it('ranks memories for prompts in languages that use accents (audit C7)', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'auth.md'), '# Xác thực\nHệ thống xác thực dùng JWT hết hạn sau một giờ.\n', 'utf8');
    await writeFile(path.join(tmpDir, PROJECT_MEMORY_DIR, 'billing.md'), '# Billing\nInvoices are monthly.\n', 'utf8');
    const context = await new MemoryManager().collectRelevant(tmpDir, 'cập nhật hệ thống xác thực', 1);
    expect(context.entries[0]?.path).toBe('memories/auth.md');
  });

  it('keeps the previous text of an overwritten memory outside the memory folder and leaves no temp file', async () => {
    await mkdir(path.join(tmpDir, PROJECT_MEMORY_DIR), { recursive: true });
    const file = path.join(tmpDir, PROJECT_MEMORY_DIR, 'decisions.md');
    await writeFile(file, '# Decisions\nUser wrote this by hand.\n', 'utf8');
    await applyMemoryProposal(tmpDir, { path: 'decisions.md', content: '# Decisions\nAgent rewrite.\n' });
    expect(await readFile(file, 'utf8')).toContain('Agent rewrite.');
    expect(await readFile(projectStatePath(tmpDir, 'memory-backups', 'memories__decisions.md.prev'), 'utf8')).toContain('User wrote this by hand.');
    expect((await readdir(path.join(tmpDir, PROJECT_MEMORY_DIR))).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('does not write a backup for a brand new memory or an unchanged one', async () => {
    await applyMemoryProposal(tmpDir, { path: 'new.md', content: 'one' });
    await applyMemoryProposal(tmpDir, { path: 'new.md', content: 'one' });
    await expect(readdir(projectStatePath(tmpDir, 'memory-backups'))).rejects.toThrow();
  });
});
