import { describe, expect, it } from 'vitest';
import { parseAuditCommand } from '@/lib/code-space/client/auditCommand';

describe('parseAuditCommand', () => {
  it('reads the whole project, or the folders named', () => {
    expect(parseAuditCommand('/security-audit')).toEqual({ scope: [] });
    expect(parseAuditCommand('/security-audit src api/')).toEqual({ scope: ['src', 'api'] });
    expect(parseAuditCommand('/security-audit src src/')).toEqual({ scope: ['src'] });
  });

  it('leaves other text for the agent', () => {
    expect(parseAuditCommand('/security-auditor')).toBeNull();
    expect(parseAuditCommand('please /security-audit')).toBeNull();
  });

  it('refuses a path that leaves the project or looks like a flag', () => {
    expect(parseAuditCommand('/security-audit ../secrets')).toMatchObject({ error: expect.any(String) });
    expect(parseAuditCommand('/security-audit /etc')).toMatchObject({ error: expect.any(String) });
    expect(parseAuditCommand('/security-audit --all')).toMatchObject({ error: expect.any(String) });
    expect(parseAuditCommand('/security-audit a;rm')).toMatchObject({ error: expect.any(String) });
  });
});
