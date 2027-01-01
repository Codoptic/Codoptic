import { describe, expect, it } from 'vitest';
import { textOnlyOutcome } from '../loop';
import type { ToolOutcome } from '../tool';

const view = { server: 'lab-chart', tool: 'show_chart', uri: 'ui://lab-chart/view.html', text: 'Chart.', keep: { key: 'k1', resultId: 'r1' } };

describe('a tool result from a handed-over task or a saved how-to', () => {
  it('keeps the app view in a normal turn', () => {
    const outcome: ToolOutcome = { text: 'Chart.', appView: view };
    expect(textOnlyOutcome(outcome, false)).toBe(outcome);
  });

  it('shows text only when the run is text only', () => {
    const outcome: ToolOutcome = { text: 'Chart.', failed: false, private: true, appView: view };
    const shown = textOnlyOutcome(outcome, true);
    expect(shown).not.toHaveProperty('appView');
    expect(shown).toEqual({ text: 'Chart.', failed: false, private: true });
  });

  it('leaves a result without a view as it is, text only or not', () => {
    const outcome: ToolOutcome = { text: 'Done.' };
    expect(textOnlyOutcome(outcome, true)).toBe(outcome);
  });
});
