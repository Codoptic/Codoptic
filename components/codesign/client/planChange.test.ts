import { describe, expect, it } from 'vitest';
import { newDesign } from '@/lib/codesign/template';
import type { DesignOp } from '@/lib/codesign/types';
import { planChange } from './planChange';

const design = newDesign('abcdef0123456789', 'Test', 'screen', 1000);
const rename: DesignOp = { op: 'title', title: 'Renamed' };

describe('planChange', () => {
  it('applies the operations at once to the copy the screen shows, and asks the server to do the same from the same revision', () => {
    const plan = planChange(design, [rename], 'req-1', 'Renamed the design');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.next.title).toBe('Renamed');
    expect(design.title).toBe('Test');
    expect(plan.request).toEqual({ base: design.revision, by: 'person', ops: plan.applied, label: 'Renamed the design', requestId: 'req-1' });
  });

  it('passes a merge key on, so one drag or one run of arrow presses is one History step', () => {
    const plan = planChange(design, [rename], 'req-3', 'Moved', 'drag:prop-x:1');
    expect(plan.ok && plan.request.merge).toBe('drag:prop-x:1');
  });

  it('refuses a change that does not fit, with the reason and no request to send', () => {
    const plan = planChange(design, [{ op: 'board.remove', board: 'missing' }], 'req-2', 'Removed');
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.detail.length).toBeGreaterThan(0);
  });
});
