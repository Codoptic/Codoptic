import { describe, expect, it } from 'vitest';
import type { TeamCardMember } from '@/lib/code-space/runtime/team/teamCard';
import { memberName } from '../teamCardLines';

const member = (items: string[]): TeamCardMember => ({ id: 'helper:r/h1', helperId: 'h1', role: 'implementer', state: 'running', items, unread: 0, canMessage: true, canStop: true });

describe('memberName, shared by the Mac card and the phone', () => {
  it('names a member by its one item, over the task title', () => {
    expect(memberName(member(['Price module with tests']), 'Add price, stock and slug modules')).toBe('Price module with tests');
  });
  it('uses the task title when the member has no single item, and the role when there is no title', () => {
    expect(memberName(member(['One', 'Two']), 'Build the modules')).toBe('Build the modules');
    expect(memberName(member([]), undefined)).toBe('implementer');
  });
});
