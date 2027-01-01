import { describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '../context';
import type { ToolHost } from '../host';
import { toolSearch } from '../integrationTools';

const host = {} as ToolHost;
const search = (ctx: Partial<CodeAgentContext>) =>
  toolSearch(host, { id: 't1', name: 'tool_search', input: { query: 'propose_number' } } as never, ctx as CodeAgentContext).content;

describe('tool_search lists the measure card only where it is offered', () => {
  it('lists it in a plain Code-mode run', () => {
    expect(search({ permissionMode: 'code' })).toContain('propose_number_goal');
  });

  it('does not list it in Ask or Plan mode, for a helper, or in a goal or unattended run', () => {
    expect(search({ permissionMode: 'ask' })).not.toContain('propose_number_goal');
    expect(search({ permissionMode: 'plan' })).not.toContain('propose_number_goal');
    expect(search({ permissionMode: 'code', isSubagent: true })).not.toContain('propose_number_goal');
    expect(search({ permissionMode: 'code', approvalTimeoutMs: 60_000 })).not.toContain('propose_number_goal');
    expect(search({ permissionMode: 'code', goesOnByItself: true })).not.toContain('propose_number_goal');
  });
});
