/**
 * The last "Try it" of an agent, kept in the Tic's own folder so a private run stays on this Mac. The Agents screen shows it, and
 * one press saves a row as an example. Nothing here is sent or shared.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../../code-space/runtime/atomicWrite';
import { ticFolder } from '../store';

/** 'ran' is a one-off run on a new input: it has no expected result until the person saves it. */
export type TryOutcome = 'met' | 'not met' | 'not run' | 'ran';

export interface TryExample {
  input: string;
  expected: string;
  output: string;
  outcome: TryOutcome;
  why: string;
}

export interface LastTry {
  at: number;
  agent: string;
  examples: TryExample[];
}

const fileOf = (ticId: string) => path.join(ticFolder(ticId), 'agents', 'last-try.json');

export async function keepLastTry(ticId: string, record: LastTry): Promise<void> {
  await writeFileAtomic(fileOf(ticId), JSON.stringify(record), 0o600);
}

export async function readLastTry(ticId: string): Promise<LastTry | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(fileOf(ticId), 'utf8')) as LastTry;
    return Array.isArray(parsed?.examples) ? parsed : null;
  } catch {
    return null;
  }
}
