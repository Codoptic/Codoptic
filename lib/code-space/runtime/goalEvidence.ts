import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { goalDir } from './goalStore';

/**
 * What a goal's tools returned, kept beside the goal instead of read back from the conversation. A long run's conversation is summed
 * up again and again, and each time the output that proved a point in its first hour went with it: the check then saw the last few
 * calls and sent the agent back to prove everything anew, or judged by the one test run still in view.
 */

export interface EvidenceRecord {
  n: number;
  at: number;
  tool: string;
  input: string;
  /** Same tool and input: only the last answer says how things are now. */
  same: string;
  result: string;
  failed: boolean;
  /** Files that changed while this call ran. */
  changed: string[];
}

const INPUT_CHARS = 700;
const RESULT_CHARS = 3_000;
/** What an earlier command keeps of its output once the newest calls have taken their part. */
const EARLIER_CHARS = 900;
const RECENT_CHARS = 60_000;
const WHOLE_CHARS = 120_000;
/** Records held; past this the oldest reads go first, then the oldest of the rest. */
const RECORDS_KEPT = 4_000;
const CHANGES_NAMED = 12;
/** Files named in the listing of what is on disk; a longer list would push what the commands printed out of the check. */
const FILES_LISTED = 200;
const FILE_READ_BYTES = 1_000_000;
const FROM_DISK = 'Codoptic, from the disk';
/** Calls that run something: their output is proof. The others show what a file or page says. */
const RUNS = new Set(['run_command', 'run_validation_matrix', 'run_script', 'job_output', 'terminal_read', 'terminal_wait', 'browser_preview_check', 'browser_open', 'browser_click', 'browser_type', 'browser_eval', 'browser_console', 'user_browser', 'computer', 'spawn_subagent', 'wait_subagents', 'compile_diagram', 'check_logs', 'pull_request_status']);

/** A helper's report is its own account of a run, so it cannot be quoted as output. */
const REPORTS = new Set(['spawn_subagent', 'wait_subagents']);
const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim();
/** A run's result without the lines that repeat the command and its exit status: a command quoted back is not its output. */
const outputOf = (result: string) => result.split('\n').filter((line) => !/^(\$ |Exit code )/.test(line)).join('\n');

export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.4);
  return `${text.slice(0, head)}\n[${(text.length - max).toLocaleString('en-AU')} characters left out]\n${text.slice(-(max - head))}`;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);

type Files = ReadonlyMap<string, { afterContent: string; deleted?: boolean }>;

/** A new goal in the same session starts with none of the last one's evidence. */
function fileOf(goal: { sessionId: string; createdAt: number }): string {
  return path.join(goalDir(), 'evidence', `${digest(`${goal.sessionId}:${goal.createdAt}`)}.jsonl`);
}

/** A run, as the command sent and what it printed. */
export interface RunOutput { command: string; output: string }

export class GoalEvidence {
  private records: EvidenceRecord[] = [];
  private seen = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();
  private last = 0;

  /** No file: an ordinary run's calls, held in memory in case it becomes a goal. */
  private constructor(private readonly file: string) {}

  static unkept(): GoalEvidence {
    return new GoalEvidence('');
  }

  /** `earlier` is what the run did before it became this goal, so that the check is not told that nothing was done. */
  static async open(goal: { sessionId: string; createdAt: number }, files: Files = new Map(), earlier?: GoalEvidence): Promise<GoalEvidence> {
    const evidence = new GoalEvidence(fileOf(goal));
    const text = await fs.readFile(evidence.file, 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (!line) continue;
      // A line a crash cut short is left out; the rest still counts.
      try {
        const record = JSON.parse(line) as EvidenceRecord;
        if (typeof record.n === 'number' && typeof record.result === 'string' && Array.isArray(record.changed)) evidence.records.push(record);
      } catch { /* cut short */ }
    }
    evidence.last = evidence.records.at(-1)?.n ?? 0;
    for (const record of earlier?.records ?? []) evidence.records.push({ ...record, n: (evidence.last += 1) });
    evidence.lookAt(files);
    const before = evidence.records.length;
    evidence.trim();
    if (earlier?.records.length) {
      await fs.mkdir(path.dirname(evidence.file), { recursive: true, mode: 0o700 });
      await evidence.rewrite();
    } else if (evidence.records.length < before) await evidence.rewrite();
    return evidence;
  }

  /** The files that differ from the last look. */
  private lookAt(files: Files): string[] {
    const changed: string[] = [];
    for (const [file, entry] of files) {
      const now = entry.deleted ? 'deleted' : digest(entry.afterContent);
      if (this.seen.get(file) !== now) changed.push(file);
      this.seen.set(file, now);
    }
    return changed;
  }

  /** Records one finished call. The write goes on by itself: a disk that is full must not stop the work. */
  note(call: { name: string; input: unknown }, result: { content: string; isError?: boolean }, files: Files): void {
    const input = JSON.stringify(call.input ?? {});
    const record: EvidenceRecord = {
      n: (this.last += 1), at: Date.now(), tool: call.name, input: clip(input, INPUT_CHARS), same: digest(`${call.name}\n${input}`),
      result: clip(result.content, RESULT_CHARS), failed: Boolean(result.isError), changed: this.lookAt(files),
    };
    this.records.push(record);
    if (!this.file) return this.trimWhenFull();
    this.writing = this.writing.then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await fs.appendFile(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    }).catch((error) => console.warn('[goal] evidence was not saved:', error instanceof Error ? error.message : error));
    this.trimWhenFull();
  }

  /**
   * Which files of this goal are on disk now, looked up by Codoptic and not reported by the agent. "Tests exist for the store, the
   * report and the command line" was sent back four times with the three files in plain sight, because no command had printed their
   * names since the last change (2 January 2027). It says that a file is there and how long it is, and nothing about what it does.
   */
  async noteFiles(root: string, files: Files): Promise<void> {
    const names = [...new Set([...this.records.flatMap((record) => record.changed), ...files.keys()])].sort();
    const lines = await Promise.all(names.slice(0, FILES_LISTED).map(async (name) => {
      const info = await fs.stat(path.join(root, name)).catch(() => null);
      if (!info?.isFile()) return '';
      if (info.size > FILE_READ_BYTES) return `${name} (${info.size.toLocaleString('en-AU')} bytes)`;
      const text = await fs.readFile(path.join(root, name), 'utf8').catch(() => '');
      const count = text.trim() ? text.replace(/\n$/, '').split('\n').length : 0;
      return `${name} (${count === 0 ? 'empty' : `${count} ${count === 1 ? 'line' : 'lines'}`})`;
    }));
    const there = lines.filter(Boolean);
    if (!there.length) return;
    const more = names.length - FILES_LISTED;
    this.note({ name: 'run_command', input: { command: 'list the files this goal made or changed that are on disk now', by: FROM_DISK } }, { content: [...there, ...(more > 0 ? [`and ${more} more, not listed`] : [])].join('\n') }, files);
  }

  /** What noteFiles last found, for a point that is about files being there. */
  filesOnDisk(): string | undefined {
    return this.records.findLast((record) => record.input.includes(FROM_DISK))?.result;
  }

  private trimWhenFull(): void {
    if (this.records.length <= RECORDS_KEPT * 1.25) return;
    this.trim();
    if (this.file) this.writing = this.writing.then(() => this.rewrite());
  }

  /**
   * The tool that just refused the same thing several times in a row, if one did. Live: after six equal edit errors the agent asked
   * the person whether to report the work as blocked, and a goal with hours left stood still. A command that fails is about the
   * work or the computer, so it is left out.
   */
  toolTrouble(): { tool: string; times: number; error: string } | null {
    const latest = this.records.at(-1);
    if (!latest?.failed || latest.tool === 'run_command' || latest.tool === 'ask_clarifying_questions') return null;
    const kind = (record: EvidenceRecord) => `${record.tool}:${record.result.slice(0, 200).replace(/\d+/g, '')}`;
    let times = 0;
    for (let at = this.records.length - 1; at >= 0 && this.records[at]!.failed && kind(this.records[at]!) === kind(latest); at -= 1) times += 1;
    return times >= 3 ? { tool: latest.tool, times, error: latest.result.slice(0, 600) } : null;
  }

  /** The number of the last call recorded. */
  mark(): number {
    return this.last;
  }

  /** Whether the agent ran something after that call. Codoptic's own mission checks run every round, so they do not count. */
  ranSince(mark: number): boolean {
    return this.records.some((record) => record.n > mark && RUNS.has(record.tool) && !record.input.includes('"by":"Codoptic'));
  }

  saved(): Promise<void> {
    return this.writing;
  }

  private trim(): void {
    if (this.records.length <= RECORDS_KEPT) return;
    const current = this.current();
    // What changed files is needed to say which proof is out of date, so those stay before reads do.
    const spare = this.records.length - RECORDS_KEPT;
    const worth = (record: EvidenceRecord) => (record.changed.length ? 2 : current.has(record.n) ? (RUNS.has(record.tool) ? 2 : 1) : 0);
    const gone = new Set([...this.records].sort((a, b) => worth(a) - worth(b) || a.n - b.n).slice(0, spare).map((record) => record.n));
    this.records = this.records.filter((record) => !gone.has(record.n));
  }

  private async rewrite(): Promise<void> {
    const next = `${this.file}.next`;
    await fs.writeFile(next, this.records.map((record) => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600 }).then(() => fs.rename(next, this.file)).catch(() => undefined);
  }

  /** The records no later call with the same input has replaced. */
  private current(): Set<number> {
    const latest = new Map<string, number>();
    for (const record of this.records) latest.set(record.same, record.n);
    return new Set(latest.values());
  }

  /**
   * Equal before and after a stretch of work that found nothing new and changed nothing. A refused or failed call is no progress, and
   * neither is the same check with the same outcome: the times and counts it prints differ on every run, so digits are left out.
   */
  progress(): string {
    const outcomes = new Set(this.records.filter((record) => !record.failed).map((record) => digest(`${record.same}${record.result.replace(/\d+/g, '')}`)));
    return `${outcomes.size}:${digest([...this.seen].sort().map((entry) => entry.join(' ')).join('\n'))}`;
  }

  /**
   * Whether some run printed this line. Looked up in what runs returned, never in what was sent to them. Several lines count when one
   * run printed each of them, so a test summary can be quoted without the lines between.
   */
  printed(line: string): boolean {
    return this.printers(line).length > 0;
  }

  /** The newest run that printed this line; null when none did, or a file changed since and the line may no longer be true. */
  proves(line: string): RunOutput | null {
    const newest = this.printers(line).at(-1);
    return newest && !this.records.some((record) => record.n > newest.n && record.changed.length) ? { command: newest.input, output: outputOf(newest.result) } : null;
  }

  private printers(line: string): EvidenceRecord[] {
    const wanted = squeeze(line);
    if (wanted.length < 4) return [];
    const parts = line.split('\n').map(squeeze).filter(Boolean);
    return this.records.filter((record) => {
      if (!RUNS.has(record.tool) || REPORTS.has(record.tool)) return false;
      const output = outputOf(record.result);
      const flat = squeeze(output);
      if (flat.includes(wanted)) return true;
      if (parts.length < 2) return false;
      // A short part is in nearly every output, so it has to be a whole line there.
      const lines = new Set(output.split('\n').map(squeeze));
      return parts.every((part) => (part.length >= 4 ? flat.includes(part) : lines.has(part)));
    });
  }

  /** The newest calls in full, then what earlier commands printed, oldest first. Each says which files changed after it. */
  text(max = WHOLE_CHARS): string {
    if (!this.records.length) return '(The agent called no tools.)';
    const current = this.current();
    const after = new Map<number, string>();
    const later = new Set<string>();
    for (const record of [...this.records].reverse()) {
      if (later.size) after.set(record.n, `${[...later].slice(-CHANGES_NAMED).reverse().join(', ')}${later.size > CHANGES_NAMED ? ` and ${later.size - CHANGES_NAMED} more` : ''}`);
      for (const file of record.changed) {
        later.delete(file);
        later.add(file);
      }
    }
    const entry = (record: EvidenceRecord, chars: number) => [
      `#${record.n} ${record.tool} ${record.input}`,
      after.has(record.n) ? `[Files changed after this call: ${after.get(record.n)}]` : '',
      `${record.failed ? 'FAILED: ' : ''}${clip(record.result, chars)}`,
    ].filter(Boolean).join('\n');
    const chosen = new Map<number, string>();
    const left = this.records.filter((record) => current.has(record.n)).reverse();
    let size = 0;
    const take = (record: EvidenceRecord, chars: number, room: number) => {
      const text = entry(record, chars);
      if (size + text.length > room) return false;
      chosen.set(record.n, text);
      size += text.length;
      return true;
    };
    const recent = Math.min(RECENT_CHARS, max / 2);
    let next = 0;
    while (next < left.length && take(left[next]!, RESULT_CHARS, recent)) next += 1;
    const earlier = left.slice(next);
    for (const record of earlier.filter((item) => RUNS.has(item.tool))) if (!take(record, EARLIER_CHARS, max)) break;
    for (const record of earlier.filter((item) => !RUNS.has(item.tool))) if (!take(record, EARLIER_CHARS, max)) break;
    const missing = left.length - chosen.size;
    return [missing ? `(${missing} earlier calls are left out.)` : '', ...[...chosen].sort(([a], [b]) => a - b).map(([, text]) => text)].filter(Boolean).join('\n\n---\n\n');
  }
}
