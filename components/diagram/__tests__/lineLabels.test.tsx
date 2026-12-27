import { describe, expect, it } from 'vitest';
import { showLineLabels } from '../lineLabels';
import { LINE_LABEL_SCALE } from '../OverviewLabels';

function diagram() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = [
    '<g data-kind="edge" data-id="e1" data-source="a" data-target="b"><g data-kind="edge-label"></g></g>',
    '<g data-kind="edge" data-id="e2" data-source="c" data-target="d"><g data-kind="edge-label"></g></g>',
  ].join('');
  return svg;
}

describe('line labels on a zoomed-out picture', () => {
  it('shows only the labels of lines that touch the hovered box or line', () => {
    const svg = diagram();
    showLineLabels(svg, 'a');
    const shown = Array.from(svg.querySelectorAll('.is-shown')).map((el) => el.parentElement?.getAttribute('data-id'));
    expect(shown).toEqual(['e1']);
    showLineLabels(svg, 'e2');
    expect(Array.from(svg.querySelectorAll('.is-shown')).map((el) => el.parentElement?.getAttribute('data-id'))).toEqual(['e2']);
    showLineLabels(svg, null);
    expect(svg.querySelectorAll('.is-shown')).toHaveLength(0);
  });

  it('hides a label under 11 px on screen: the threshold is 11 px at 9.5 px type', () => {
    expect(9.5 * LINE_LABEL_SCALE).toBeCloseTo(11);
  });
});
