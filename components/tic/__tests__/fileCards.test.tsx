// @vitest-environment happy-dom
/** Files a tool returned: a picture shows inline with Enlarge, Save and Copy; any other file is a card with Open and Save. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ThreadItems } from '../Thread';
import { FileCards, ticFileUrl } from '../FileCards';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (files: Parameters<typeof FileCards>[0]['files']) => act(() => root.render(<FileCards files={files} />));

describe('file cards', () => {
  it('shows a picture inline from the Tic route, with Enlarge, Save and Copy', () => {
    render([{ path: 'images/fox-1.png', mime: 'image/png', name: 'fox-1.png' }]);
    const img = host.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/api/tic/files?path=images%2Ffox-1.png');
    expect(host.querySelector('a[download="fox-1.png"]')).not.toBeNull();
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(expect.arrayContaining(['Enlarge', 'Copy']));
  });

  it('shows any other file as a card with its name, type, Open and Save, and never as an image', () => {
    render([{ path: 'notes/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' }]);
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('plan.pdf');
    expect(host.textContent).toContain('application/pdf');
    const open = [...host.querySelectorAll('a')].find((a) => a.textContent?.includes('Open'));
    expect(open?.getAttribute('target')).toBe('_blank');
    expect(open?.getAttribute('rel')).toContain('noopener');
  });

  it('does not show an SVG as a picture: it is a card', () => {
    render([{ path: 'images/x.svg', mime: 'image/svg+xml', name: 'x.svg' }]);
    expect(host.querySelector('img')).toBeNull();
  });

  it('encodes the path into the address', () => {
    expect(ticFileUrl({ path: 'a b/c&d.png' })).toBe('/api/tic/files?path=a%20b%2Fc%26d.png');
  });

  it('shows a tool result with files in the thread, and leaves out a tool result without them', () => {
    const at = Date.now();
    act(() => root.render(
      <ol>
        <ThreadItems
          entries={[
            { id: 't1', at, role: 'tool', toolCallId: 'c1', toolName: 'image_gen', text: 'Made one picture.', files: [{ path: 'images/fox-1.png', mime: 'image/png', name: 'fox-1.png' }] },
            { id: 't2', at, role: 'tool', toolCallId: 'c2', toolName: 'list', text: 'Nothing to show.' },
          ]}
          name="Tic" busy={false} now={at} readOnly={false}
        />
      </ol>,
    ));
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/tic/files?path=images%2Ffox-1.png');
    expect(host.textContent).not.toContain('Nothing to show.');
  });
});
