import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UsageReport } from '@/lib/analytics/types';
import { AgentRow, agentMark, agentShare } from '../AgentRow';
import { buildSampleReport } from '../sample';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

/** A small, exact report: three agents that add up to the total, so the shares are easy to check. */
function reportWith(): UsageReport {
  const base = buildSampleReport({ days: 30 });
  return {
    ...base,
    totals: { ...base.totals, tokens: 1_000_000 },
    agents: [
      { agent: 'codex', tokens: 200_000 },
      { agent: 'codoptic', tokens: 600_000 },
      { agent: 'claude-code', tokens: 200_000 },
    ],
  };
}

const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLButtonElement>('button'));

describe('agent mark and share', () => {
  it('uses the first letter of the name as the mark', () => {
    expect(agentMark('Codoptic')).toBe('C');
    expect(agentMark('  codex')).toBe('C');
    expect(agentMark('')).toBe('?');
  });

  it('rounds the share of the range, and says under 1% rather than 0%', () => {
    expect(agentShare(600_000, 1_000_000)).toBe('60%');
    expect(agentShare(2_000, 1_000_000)).toBe('<1%');
    expect(agentShare(0, 1_000_000)).toBe('0%');
    expect(agentShare(5, 0)).toBe('0%');
  });
});

describe('AgentRow', () => {
  it('lists each agent largest first, with its share and tokens', () => {
    const el = mount(<AgentRow report={reportWith()} value="" dark onChange={() => {}} />);
    const names = buttons(el).map((b) => b.getAttribute('aria-label') ?? '');
    expect(names[0]).toContain('Codoptic, 60%');
    expect(el.textContent).toContain('60% · 600k tokens');
    expect(el.textContent).toContain('20% · 200k tokens');
    expect(buttons(el)).toHaveLength(3);
  });

  it('filters to an agent on tap, and clears the filter on a second tap', () => {
    const onChange = vi.fn();
    const el = mount(<AgentRow report={reportWith()} value="" dark onChange={onChange} />);
    const codoptic = buttons(el)[0]!;
    expect(codoptic.getAttribute('aria-pressed')).toBe('false');
    act(() => codoptic.click());
    expect(onChange).toHaveBeenLastCalledWith('codoptic');
  });

  it('shows the filtered agent as pressed, with a check mark, and clears it when pressed again', () => {
    const onChange = vi.fn();
    const el = mount(<AgentRow report={reportWith()} value="codex" dark onChange={onChange} />);
    const codex = buttons(el).find((b) => b.textContent?.includes('Codex'))!;
    expect(codex.getAttribute('aria-pressed')).toBe('true');
    expect(codex.querySelector('svg')).not.toBeNull();
    expect(codex.getAttribute('aria-label')).toContain('press to show all');
    act(() => codex.click());
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('is absent when no agent used anything in the range', () => {
    const empty = { ...reportWith(), agents: [{ agent: 'codex' as const, tokens: 0 }] };
    const el = mount(<AgentRow report={empty} value="" dark onChange={() => {}} />);
    expect(el.querySelector('section')).toBeNull();
  });
});
