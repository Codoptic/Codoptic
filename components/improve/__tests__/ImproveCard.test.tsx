import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImproveCard } from '../ImproveCard';
import type { ImproveCardProposal, ImproveProvider, TryResult } from '@/lib/code-space/client/improveRequests';
import { proposeImproveCard, startImproveGoal, tryImproveMeasure } from '@/lib/code-space/client/improveRequests';

vi.mock('@/lib/code-space/client/improveRequests', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/client/improveRequests')>()),
  tryImproveMeasure: vi.fn(),
  startImproveGoal: vi.fn(),
  proposeImproveCard: vi.fn(),
}));
const tryMock = vi.mocked(tryImproveMeasure);
const startMock = vi.mocked(startImproveGoal);
const proposeMock = vi.mocked(proposeImproveCard);
// Earlier cases never reach the second question: when they do, the model names no card.
proposeMock.mockResolvedValue({ card: null, unreachable: false });
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const result = (patch: Partial<TryResult>): TryResult => ({ ok: false, sample: '', notices: [], choices: [], frozen: [], ...patch });

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
const provider: ImproveProvider = { providerId: 'x', model: 'y', apiKey: '' };

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}
function rerender(node: React.ReactElement) {
  act(() => root?.render(node));
}
function field(label: string): HTMLInputElement {
  const input = [...(container?.querySelectorAll('input') ?? [])].find((item) => item.closest('label, div')?.textContent?.includes(label));
  if (!input) throw new Error(`no field ${label}`);
  return input as HTMLInputElement;
}
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function button(name: string): HTMLButtonElement {
  const found = [...(container?.querySelectorAll('button') ?? [])].find((item) => item.textContent?.trim().startsWith(name));
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

const blank = (reason: string): ImproveCardProposal => ({ sentence: 'make the build faster', settings: { command: '', rule: { kind: 'line', pattern: '' }, direction: 'lower' }, reason });
const answered = (command: string, pattern: string): ImproveCardProposal => ({ sentence: 'make the build faster', settings: { command, rule: { kind: 'line', pattern }, direction: 'lower' }, reason: 'Reads the build time.' });

describe('ImproveCard while the model is asked', () => {
  it('shows the working line and holds Start until the answer comes', () => {
    const onStarted = vi.fn();
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={onStarted} />);
    expect(container?.textContent).toContain('Working out the measure...');
    expect(button('Start').getAttribute('aria-disabled')).toBe('true');
  });

  it('fills the fields when the answer comes', () => {
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    rerender(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    expect(field('Command that prints the number').value).toBe('npm run bench');
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+)');
    expect(container?.textContent).toContain('Reads the build time.');
  });

  it('never overwrites a field the person has typed into', () => {
    render(<ImproveCard card={blank('Working out the measure...')} pending projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    type(field('Command that prints the number'), 'make bench');
    rerender(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    expect(field('Command that prints the number').value).toBe('make bench');
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+)');
  });

  it('says when nothing will run to show that the results are still right', () => {
    const view = render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    expect(view.textContent).toContain('With no check');
    type(field('Checks that must still pass'), 'npm test');
    expect(view.textContent).not.toContain('With no check');
  });

  it('closes through the Close button', () => {
    const onClose = vi.fn();
    render(<ImproveCard card={blank('Say which number to improve, or fill in the card.')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} onClose={onClose} />);
    act(() => button('Close').click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('presses a printed number to set the rule, and the card says what it reads', async () => {
    tryMock.mockResolvedValue(result({ ok: true, value: 12.5, sample: 'time: 12.5 s', choices: [{ value: 12.5, context: 'time: 12.5 s', rule: { kind: 'line', pattern: 'time: ([0-9.]+) s' } }] }));
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    await flush();
    act(() => button('12.5').click());
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+) s');
    expect(container?.textContent).toContain('One run reads 12.5');
  });

  it('shows the reason in its own words, without "No number was found"', async () => {
    tryMock.mockResolvedValue(result({ ok: false, error: 'This folder is not a git project, so an improve run cannot start from a commit.' }));
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    await flush();
    expect(container?.textContent).toContain('This folder is not a git project');
    expect(container?.textContent).not.toContain('No number was found');
  });

  it('Start runs the try first, and starts only when it reads a number', async () => {
    startMock.mockResolvedValue({ ok: true, goal: {} });
    tryMock.mockResolvedValueOnce(result({ ok: false, error: 'No number matched the pattern.' }));
    const onStarted = vi.fn();
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={onStarted} />);
    await act(async () => button('Start').click());
    await flush();
    expect(tryMock).toHaveBeenCalledTimes(1);
    expect(startMock).not.toHaveBeenCalled();
    expect(container?.textContent).toContain('No number matched the pattern.');

    tryMock.mockResolvedValueOnce(result({ ok: true, value: 3, frozen: ['bench.js', 'the "bench" script in package.json'] }));
    await act(async () => button('Start').click());
    await flush();
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(container?.textContent).toContain('Frozen while the loop runs');
  });

  it('when the rule reads nothing but numbers are offered, the card does not show a red error', async () => {
    tryMock.mockResolvedValue(result({ ok: false, error: 'No number matched the pattern.', sample: 'time: 12.5 s', choices: [{ value: 12.5, context: 'time: 12.5 s', rule: { kind: 'line', pattern: 'time: ([0-9.]+) s' } }] }));
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    await flush();
    expect(container?.querySelector('[role="alert"]')).toBeNull();
    expect(container?.textContent).toContain('The rule reads no number in this output yet.');
    expect(container?.textContent).toContain('Press the number to measure.');
  });

  it('says the goal was not started when Start measures first and reads nothing', async () => {
    let answer: (value: TryResult) => void = () => undefined;
    tryMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    const onStarted = vi.fn();
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={onStarted} />);
    await act(async () => button('Start').click());
    expect(button('Measuring').getAttribute('aria-disabled')).toBe('true');
    await act(async () => answer(result({ ok: false, error: 'No number matched the pattern.', sample: 'time: 12.5 s', choices: [{ value: 12.5, context: 'time: 12.5 s', rule: { kind: 'line', pattern: 'time: ([0-9.]+) s' } }] })));
    await flush();
    expect(onStarted).not.toHaveBeenCalled();
    expect(container?.textContent).toContain('Not started: the rule read no number this time.');
    expect(button('Start')).toBeTruthy();
  });

  it('runs the command once with no rule yet, so its numbers can be pressed', async () => {
    tryMock.mockResolvedValue(result({ ok: false, error: 'No number matched the pattern.', sample: 'time: 12.5 s', choices: [{ value: 12.5, context: 'time: 12.5 s', rule: { kind: 'line', pattern: 'time: ([0-9.]+) s' } }] }));
    render(<ImproveCard card={answered('npm run bench', '')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    await flush();
    expect(tryMock).toHaveBeenCalledTimes(1);
    expect(container?.textContent).toContain('Press the number to measure below');
    act(() => button('12.5').click());
    expect(field('Pattern around the number').value).toBe('time: ([0-9.]+) s');
  });
});

describe('ImproveCard asks again with the output when no rule reads a number', () => {
  it('asks once, with the command and the printed lines, and the rule it gives fills in', async () => {
    tryMock.mockResolvedValue(result({ ok: false, error: 'No number matched the pattern.', sample: 'took 181.5 ms' }));
    proposeMock.mockResolvedValue({ card: { sentence: 'make the build faster', settings: { command: 'npm run bench', rule: { kind: 'line', pattern: 'took ([0-9.]+)' }, direction: 'lower' }, reason: 'Reads the took line.' }, unreachable: false });
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    await flush();
    expect(proposeMock).toHaveBeenCalledTimes(1);
    expect(proposeMock.mock.calls[0]?.[3]).toEqual({ command: 'npm run bench', output: 'took 181.5 ms' });
    expect(field('Pattern around the number').value).toBe('took ([0-9.]+)');
    expect(container?.textContent).toContain('The rule was filled in from the output.');
  });

  it('keeps the command the person typed, and says so when the model names no number', async () => {
    tryMock.mockResolvedValue(result({ ok: false, error: 'No number matched the pattern.', sample: 'finished in 4 steps' }));
    proposeMock.mockResolvedValue({ card: null, unreachable: false });
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    type(field('Command that prints the number'), 'make bench');
    await act(async () => button('Try the measure').click());
    await flush();
    expect(proposeMock.mock.calls[0]?.[3]).toEqual({ command: 'make bench', output: 'finished in 4 steps' });
    expect(field('Command that prints the number').value).toBe('make bench');
    expect(container?.textContent).toContain('The model named no number to read from this output.');
  });
});

describe('ImproveCard never shows a number from a measure that was changed', () => {
  it('drops a try that answers after the person changed the command', async () => {
    let answer: (value: TryResult) => void = () => undefined;
    tryMock.mockReturnValueOnce(new Promise<TryResult>((resolve) => { answer = resolve; }));
    render(<ImproveCard card={answered('npm run bench', 'time: ([0-9.]+)')} projectRoot="/p" projectName="p" sessionId="s" provider={provider} onStarted={vi.fn()} />);
    await act(async () => button('Try the measure').click());
    type(field('Command that prints the number'), 'npm run bench:fast');
    await act(async () => answer(result({ ok: true, value: 709, sample: 'time: 709 s' })));
    await flush();
    expect(container?.textContent).not.toContain('One run reads 709');
    expect(container?.textContent).not.toContain('709');
    expect(startMock).not.toHaveBeenCalled();
  });
});

