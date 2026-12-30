import { describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { createDefaultToolRegistry } from '../toolRegistry';
import { blockedByMode } from '../tools/modePolicy';

const registry = createDefaultToolRegistry();
const manager = new PermissionManager();
const levels = ['suggest_only', 'approval_required', 'auto_safe_tools', 'sandbox_autonomy', 'full_access_local'] as const;

describe('make_document asks the same as create_files at each autonomy level', () => {
  it('runs without asking where create_files runs without asking, and asks where it asks', () => {
    const make = registry.get('make_document')!;
    const create = registry.get('create_files')!;
    expect(make.riskLevel).toBe(create.riskLevel);
    for (const level of levels.filter((l) => l !== 'suggest_only')) {
      expect(manager.decide(make, level).permission, level).toBe(manager.decide(create, level).permission);
    }
  });

  it('asks at approval_required, and runs without asking at auto_safe_tools and above', () => {
    const make = registry.get('make_document')!;
    expect(manager.decide(make, 'approval_required').permission).toBe('approval_required');
    expect(manager.decide(make, 'auto_safe_tools').permission).toBe('auto');
    expect(manager.decide(make, 'sandbox_autonomy').permission).toBe('auto');
    expect(manager.decide(make, 'full_access_local').permission).toBe('auto');
  });

  it('is blocked where suggest-only forbids writes, because it cannot propose a file for review', () => {
    expect(manager.decide(registry.get('make_document')!, 'suggest_only').permission).toBe('blocked');
  });

  it('stays blocked in Plan and Ask modes, while the read tool stays open in both', () => {
    expect(blockedByMode('make_document', 'plan')).toMatch(/not available in Plan mode/);
    expect(blockedByMode('make_document', 'ask')).toMatch(/not available in Ask mode/);
    expect(blockedByMode('read_document', 'plan')).toBeNull();
    expect(blockedByMode('read_document', 'ask')).toBeNull();
  });
});

describe('check changes nothing, so it does not ask for approval', () => {
  it('asks for make_document to make or change a file, but not to check one', async () => {
    const { needsApproval } = await import('../toolExecutor');
    expect(needsApproval('make_document', { action: 'check', document: {} }, 'approval_required')).toBe(false);
    expect(needsApproval('make_document', { action: 'create', name: 'A.docx' }, 'approval_required')).toBe(true);
    expect(needsApproval('make_document', { action: 'edit', path: 'A.docx' }, 'approval_required')).toBe(true);
    expect(needsApproval('create_files', { files: [] }, 'approval_required')).toBe(true);
  });
});
