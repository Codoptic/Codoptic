import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { reverseDir } from './limits';
import type { Fact } from './scan';

/** One recorded fact about a target. A spec can cite it by id, and only by ids that exist here. */
export interface Evidence {
  id: string;
  target: string;
  kind: string;
  where: string;
  quote: string;
  value?: string;
  how: string;
}

const MAX_RECORDS = 50_000;

function ledgerFile(target: string): string {
  return path.join(reverseDir(), 'ledgers', `${target}.json`);
}

export function evidenceId(target: string, fact: Pick<Fact, 'kind' | 'where' | 'quote'>): string {
  return `ev_${createHash('sha256').update(`${target}\n${fact.kind}\n${fact.where}\n${fact.quote}`).digest('hex').slice(0, 12)}`;
}

export function loadLedger(target: string): Record<string, Evidence> {
  const file = ledgerFile(target);
  if (!existsSync(file)) return {};
  return (JSON.parse(readFileSync(file, 'utf8')) as { records: Record<string, Evidence> }).records;
}

/** Adds facts to the target's ledger (same fact, same id) and returns their evidence records. */
export function appendEvidence(target: string, facts: Fact[]): Evidence[] {
  const records = loadLedger(target);
  const out: Evidence[] = [];
  for (const fact of facts) {
    const id = evidenceId(target, fact);
    const record: Evidence = { id, target, kind: fact.kind, where: fact.where, quote: fact.quote, value: fact.value, how: fact.how };
    if (!records[id] && Object.keys(records).length >= MAX_RECORDS) throw new Error(`the evidence ledger for this target is full (${MAX_RECORDS} records)`);
    records[id] = record;
    out.push(record);
  }
  const dir = path.join(reverseDir(), 'ledgers');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${ledgerFile(target)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ records }), { mode: 0o600 });
  renameSync(tmp, ledgerFile(target));
  return out;
}
