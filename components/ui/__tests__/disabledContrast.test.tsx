import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button } from '../Button';

// Dark mode: a disabled label at 40% opacity is 3.4:1 on the panel; at 60% it is 6:1 (computed from the ink tokens).
describe('disabled Button contrast', () => {
  it('dims a disabled button to 60%, which keeps its label readable in dark mode', () => {
    const html = renderToStaticMarkup(<Button disabled>Save</Button>);
    expect(html).toContain('disabled:opacity-60');
    expect(html).not.toContain('disabled:opacity-40');
  });
});
