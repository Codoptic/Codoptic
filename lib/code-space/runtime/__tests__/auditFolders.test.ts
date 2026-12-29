import { describe, expect, it } from 'vitest';
import { AuditFolderSchema } from '@/lib/code-space/runtime/auditFolders';

describe('the folders an audit may be limited to', () => {
  it('takes a path inside the project', () => {
    expect(AuditFolderSchema.safeParse('src/api').success).toBe(true);
    expect(AuditFolderSchema.safeParse('app').success).toBe(true);
  });

  it('refuses a path that leaves the project or is not a path', () => {
    expect(AuditFolderSchema.safeParse('../other').success).toBe(false);
    expect(AuditFolderSchema.safeParse('src/../../etc').success).toBe(false);
    expect(AuditFolderSchema.safeParse('/etc').success).toBe(false);
    expect(AuditFolderSchema.safeParse('--all').success).toBe(false);
    expect(AuditFolderSchema.safeParse('a b').success).toBe(false);
  });
});
