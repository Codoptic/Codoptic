import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('../../../lib/cache/draftCache', () => ({
  deleteDraft: vi.fn(async () => undefined),
  loadDraft: vi.fn(async () => null),
  saveDraft: vi.fn(async () => undefined),
  writeDraftShadow: vi.fn(() => undefined),
  saveProjectCatalog: vi.fn(async () => undefined),
  loadProjectCatalog: vi.fn(async () => null),
  saveGenerationRun: vi.fn(async () => undefined),
}));

// No IndexedDB in this environment: keeping the current diagram is stubbed to succeed, and one test makes it fail.
vi.mock('../../../lib/state/projectSnapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../lib/state/projectSnapshot')>()),
  keepCurrent: vi.fn(async () => true),
}));

import { keepCurrent } from '../../../lib/state/projectSnapshot';
import { useDiagramStore } from '../../../lib/state/store';
import { ProjectDialog } from '../ProjectDialog';
import { VersionsDialog } from '../VersionsDialog';
import { ProjectToolbar } from '../ProjectToolbar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
  await settle();
}

/** All alert messages on screen, in order. The saved-projects error can also be showing, so callers search for their text. */
function alertText(): string {
  return [...container.querySelectorAll('[role="alert"]')].map((el) => el.textContent ?? '').join(' | ');
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ProjectDialog', () => {
  it('shows a loading state, then an error state when saved projects cannot be read', async () => {
    // happy-dom has no IndexedDB, so reading the saved projects fails. The dialog must say so rather than look empty.
    const onStatus = vi.fn();
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={() => undefined} onStatus={onStatus} />,
    );
    expect(container.textContent).toContain('The saved projects could not be read.');
    expect(container.textContent).not.toContain('No saved projects yet');
  });

  it('refuses to save a project with an empty name, and says what to fix', async () => {
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={() => undefined} onStatus={() => undefined} />,
    );
    const input = container.querySelector('input[type="text"], input:not([type])') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, '   ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      buttonWithText('Save project')?.click();
    });
    expect(alertText()).toContain('Enter a name for the project.');
  });

  it('reports a malformed project file with a plain message and does not change the editor', async () => {
    const onStatus = vi.fn();
    const onProjectNameChange = vi.fn();
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={onProjectNameChange} onStatus={onStatus} />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['{"format": '], 'bad.diagram.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(alertText()).toMatch(/not valid JSON/);
    expect(onProjectNameChange).not.toHaveBeenCalled();
  });

  it('opens a plain DSL file, names the project after it and lists the notes', async () => {
    const onStatus = vi.fn();
    const onProjectNameChange = vi.fn();
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={onProjectNameChange} onStatus={onStatus} />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['A\r\nB\r\nC\r\nA > B\r\nB > C\r\n'], 'flow.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(onProjectNameChange).toHaveBeenCalledWith('flow');
    expect(container.querySelector('[role="region"]')?.textContent).toContain('flow.txt opened with no notes.');
  });

  it('lists compiler warnings for DSL that names nodes it never declares', async () => {
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={() => undefined} onStatus={() => undefined} />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['A > B\n'], 'loose.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(container.querySelector('[role="region"]')?.textContent).toContain('Unknown edge source "A"');
  });

  it('does not replace the diagram on screen when it cannot be kept first', async () => {
    vi.mocked(keepCurrent).mockResolvedValueOnce(false);
    useDiagramStore.setState({ dslText: 'Keep me' });
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={() => undefined} onStatus={() => undefined} />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['Other\n'], 'other.txt', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(useDiagramStore.getState().dslText).toBe('Keep me');
    expect(container.textContent).toContain('could not be kept first');
  });

  it('shows a Mermaid line that was left out, with its line number', async () => {
    const onProjectNameChange = vi.fn();
    await mount(
      <ProjectDialog open onClose={() => undefined} projectName="Shop" onProjectNameChange={onProjectNameChange} onStatus={() => undefined} />,
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['flowchart TD\nA --> B\nclassDef hot fill:#f00\n'], 'flow.mmd', { type: 'text/plain' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    const region = container.querySelector('[role="region"]')?.textContent ?? '';
    expect(region).toContain('Line 3: Not imported');
    expect(region).toContain('classDef');
  });
});

describe('VersionsDialog', () => {
  it('shows the error state when versions cannot be read, and no compare controls', async () => {
    await mount(<VersionsDialog open onClose={() => undefined} projectName="Shop" onStatus={() => undefined} />);
    expect(container.textContent).toContain('The versions could not be read.');
    expect(container.querySelector('select')).toBeNull();
  });
});

describe('ProjectToolbar', () => {
  const toolbarProps = {
    projectName: 'Shop',
    onProjectNameChange: () => undefined,
    onCopyPng: async () => undefined,
    onExportPng: () => undefined,
    onExportSvg: () => undefined,
    onOpenExport: () => undefined,
    onResetLayout: () => undefined,
    onCheckAgainstCode: () => undefined,
  };

  /** Menus render in a portal on the body, so they are found there rather than in the test container. */
  function menuItem(text: string): HTMLButtonElement | undefined {
    return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes(text));
  }

  it('offers Save as an icon, and the export and project actions in menus', async () => {
    await mount(<ProjectToolbar {...toolbarProps} />);
    expect(container.querySelector('button[aria-label="Save project"]')).toBeTruthy();
    expect(container.querySelector('[role="status"]')).toBeTruthy();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Export"]')?.click();
    });
    await settle();
    for (const label of ['PNG picture', 'SVG drawing', 'Copy as PNG', 'Project file (JSON)']) {
      expect(menuItem(label), label).toBeTruthy();
    }
  });

  it('reports a failed PNG copy in the status line', async () => {
    await mount(
      <ProjectToolbar
        {...toolbarProps}
        onCopyPng={async () => {
          throw new Error('Clipboard blocked.');
        }}
      />,
    );
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Export"]')?.click();
    });
    await settle();
    await act(async () => {
      menuItem('Copy as PNG')?.click();
    });
    await settle();
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Clipboard blocked.');
  });
});
