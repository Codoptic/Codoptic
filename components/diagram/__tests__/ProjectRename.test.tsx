import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The project is renamed, but its version history cannot move: the screen must follow the project, and say what is left behind.
vi.mock('../../../lib/state/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/state/persistence')>()),
  listProjects: vi.fn(async () => []),
  renameProject: vi.fn(async () => 'renamed'),
}));
vi.mock('../../../lib/state/versionStore', () => ({
  renameProjectVersions: vi.fn(async () => {
    throw new Error('The version history is locked.');
  }),
}));

import { ProjectDialog } from '../ProjectDialog';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ProjectDialog rename', () => {
  it('moves the screen to the new name when only the version history fails to move', async () => {
    const onStatus = vi.fn();
    const onProjectNameChange = vi.fn();
    await act(async () => {
      root.render(
        <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={onProjectNameChange} onStatus={onStatus} />,
      );
    });
    const input = container.querySelector('input:not([type])') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, 'Storefront');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const rename = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Rename saved project')!;
    await act(async () => {
      rename.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(onProjectNameChange).toHaveBeenCalledWith('Storefront');
    expect(onStatus).toHaveBeenCalledWith(expect.stringContaining('version history could not be moved'), 'error');
    expect(onStatus.mock.calls[0]![0]).not.toContain('could not be renamed');
  });
});
