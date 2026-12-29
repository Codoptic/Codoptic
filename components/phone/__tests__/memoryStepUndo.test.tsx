// @vitest-environment happy-dom
/** The phone's Undo under a step that saved or forgot a memory on the Mac: one press, sent to the Mac, and a plain reason if refused. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ send: vi.fn(async (_path: string, _body: Record<string, unknown>) => ({ ok: true, said: 'Undone.' })) }));
vi.mock('../connection', () => ({ send: m.send }));

const { MemoryStepUndo } = await import('../MemoryStepUndo');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const token = 'd'.repeat(32);
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  m.send.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

function renderUndo(expiresAt: number) {
  act(() => root.render(<MemoryStepUndo runId="run:mine" undo={{ token, label: 'Saved memory memories/prefs.md', expiresAt, path: 'memories/prefs.md' }} />));
}
function undoButton(): HTMLButtonElement | undefined {
  return [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Undo') as HTMLButtonElement | undefined;
}

describe('Undo on a phone step', () => {
  it('sends the Undo to the Mac for that run, and says it is undone', async () => {
    renderUndo(Date.now() + 10_000);
    expect(host.textContent).toContain('Saved memory memories/prefs.md');
    await act(async () => undoButton()!.click());

    expect(m.send).toHaveBeenCalledWith('act', { do: 'memory.undo', runId: 'run:mine', token });
    expect(host.textContent).toContain('Undone: Saved memory memories/prefs.md');
  });

  it('shows the Mac’s plain reason when it refuses, and keeps the step as it was', async () => {
    m.send.mockResolvedValueOnce({ ok: false, said: 'It changed since, so it stays as it is.' } as never);
    renderUndo(Date.now() + 10_000);
    await act(async () => undoButton()!.click());

    expect(host.querySelector('[role="alert"]')?.textContent).toBe('It changed since, so it stays as it is.');
    expect(undoButton()).toBeTruthy();
  });

  it('is not offered once its ten seconds are up', () => {
    renderUndo(Date.now() - 1);
    expect(undoButton()).toBeUndefined();
  });
});
