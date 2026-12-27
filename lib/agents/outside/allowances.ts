import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { processShared } from '@/lib/processShared';
import { AGENT_NAMES } from './registry';
import { OUTSIDE_AGENTS, type Allowance, type OutsideAgentId } from './types';

/**
 * The newest allowance each agent has reported, kept across restarts because Claude Code tells it only while it works. At 80% and
 * at 100% of a window the person is told once, on the same channels as for a token budget.
 */
interface Known { allowances: Partial<Record<OutsideAgentId, Allowance>>; told: string[] }

const LEVELS = [80, 100] as const;
const file = () => path.join(projectStateBase(), '_outside', 'allowances.json');
const memory = processShared<{ known: Known | null; writing: Promise<void> }>('outside.allowances', () => ({ known: null, writing: Promise.resolve() }));

function load(): Known {
  if (memory.known) return memory.known;
  let value: Partial<Known> = {};
  try {
    value = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Known>;
  } catch {
    // Nothing reported yet.
  }
  const allowances = Object.fromEntries(OUTSIDE_AGENTS.flatMap((id) => (Array.isArray(value.allowances?.[id]?.windows) ? [[id, value.allowances[id]]] : []))) as Known['allowances'];
  return (memory.known = { allowances, told: Array.isArray(value.told) ? value.told.filter((item) => typeof item === 'string') : [] });
}

export const knownAllowance = (agent: OutsideAgentId): Allowance | undefined => load().allowances[agent];

export async function noteAllowance(agent: OutsideAgentId, allowance: Allowance): Promise<void> {
  const known = load();
  const before = known.allowances[agent];
  if (before && allowance.readAt < before.readAt) return;
  // A report can name one window only. The others stay as last heard, until they have started again.
  const kept = (before?.windows ?? []).filter((window) => !allowance.windows.some((item) => item.name === window.name) && (window.resetsAt === undefined || window.resetsAt > allowance.readAt));
  known.allowances[agent] = { ...before, ...allowance, windows: [...allowance.windows, ...kept] };
  const news = allowance.windows.flatMap((window) => {
    // Reset times come back a few seconds apart, so the hour names the window.
    const key = (level: number) => `${agent}:${window.name}:${Math.round((window.resetsAt ?? 0) / 3_600_000)}:${level}`;
    const fresh = LEVELS.filter((level) => window.usedPercent >= level && !known.told.includes(key(level)));
    known.told.push(...fresh.map(key));
    return fresh.length ? [{ window, level: fresh.at(-1)! }] : [];
  });
  known.told = known.told.slice(-200);
  memory.writing = memory.writing.then(async () => {
    mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file(), JSON.stringify(known), 0o600);
  }).catch((error: unknown) => console.error('[allowance] not saved', error instanceof Error ? error.message : 'failed'));
  await memory.writing;
  for (const { window, level } of news) {
    await import('@/lib/alerts/service').then(({ alertAllowance }) => alertAllowance({ agent: AGENT_NAMES[agent], window: window.name, level, usedPercent: window.usedPercent, resetsAt: window.resetsAt }))
      .catch((error: unknown) => console.error('[allowance] alert not sent', error instanceof Error ? error.message : 'failed'));
  }
}
