import { spawnSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import type { ImplementationContract, RequirementEvidence, TaskKind } from '@/lib/code-space/core';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { declaredRequirement } from './implementationContract';
import { isTestPath, workspaceHasValidationSync } from './completionEvidence';
import { isNonCode } from './validationBaseline';
import { isRecognisedCheckCommand, ranNoTests } from './checkCommands';
import { writeFileAtomic } from './atomicWrite';
import type { ToolExecutionResult } from './tools/context';
import { commandResult, printedCodes, provenCommands, validationRuns, type RanLine } from './commandProof';

/**
 * The run's work ledger: requirement status with the evidence that proves it, and the bug-fix reproduction gate.
 * Every check is made against this run's own record of tool calls (exit codes, edit order), never against what the
 * model says it did. A run is asked once to declare its work: no run declared any by itself, so neither the checklist nor the
 * reproduction gate ever engaged (QA2, tester 3).
 */

export const TASK_KINDS: readonly TaskKind[] = ['bug_fix', 'feature', 'refactor', 'docs', 'other'];
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit_file', 'edit_notebook', 'create_files', 'apply_patch', 'propose_patch', 'propose_edit_blocks']);
/**
 * Tools whose use can be the very thing a requirement asks for ("watch it", "tell me", "open a pull request"). No command or
 * file shows those, so finished work ended as not verified (live, 27 Dec 2026). A changed source file beside one still needs its check. Reading, editing and running are left out:
 * they have proof of their own, and citing them would prove nothing about the result.
 */
const ACTION_TOOLS: ReadonlySet<string> = new Set([
  'monitor', 'wait_for', 'tell_person', 'loop_journal', 'manage_schedule', 'message_run', 'start_run', 'spawn_subagent', 'message_subagent', 'user_browser', 'computer',
  'git_commit', 'create_pull_request', 'reply_to_review', 'merge_branch', 'merge_state', 'ask_clarifying_questions', 'propose_memory_update', 'record_decision', 'mission', 'deep_research', 'web_search', 'fetch_url', 'reverse_open', 'reverse_spec',
]);
const isAction = (name: string) => ACTION_TOOLS.has(name) || name.startsWith('mcp__');
/** A completion held for open items is sent back this many times; after that the run finishes as needs review. */
export const MAX_COMPLETION_HOLDS = 2;
const DECLARE_FIRST =
  'Call declare_work with kind and requirements: each separate thing the request asks for, one checkable line each, including anything you will not be able to do. For a bug fix also give reproduce, a command that exits non-zero while the bug is there (a test or an assertion, not a print), run it and let it fail before you edit, or say notReproducedBecause.';
/**
 * A small change the person named: the only code file edited is the one their message names, by its path or its name.
 * Such an edit is not held for a declaration; larger work, several files, or a file the message does not name still is.
 * Unsure means held.
 */
/** Words that make a request a bug fix, which must be seen failing before it is changed, named file or not. */
const BUG_WORDS = /\b(?:fix|fixes|fixed|fixing|bugs?|crash(?:es|ed|ing)?|errors?|fails?|failing|failed|failure|broken|breaks?|regressions?|wrong|not working|doesn'?t work|exceptions?|throws?|hangs?|traceback|stack trace)\b/i;

function isNamedSingleEdit(editedPaths: string[], message: string): boolean {
  const code = editedPaths.filter((file) => !isTestPath(file) && !isNonCode(file));
  // A long request is larger work even when it names a file, so only a short message can name a small change.
  if (code.length !== 1 || !message.trim() || message.length > 400) return false;
  // A request that reads as a bug fix keeps the hold: the bug has to be seen failing first.
  if (BUG_WORDS.test(message)) return false;
  const file = code[0]!;
  const name = file.split('/').pop() ?? file;
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const edge = '(^|[\\s`\'"(,])';
  const end = '($|[\\s`\'")\\],.:;!?])';
  return new RegExp(`${edge}${escape(file)}${end}`).test(message) || (name.includes('.') && new RegExp(`${edge}${escape(name)}${end}`).test(message));
}
const COMMANDS_KEPT = 200;
const BROWSER_RUNS_KEPT = 50;
/** A saved ledger older than this belongs to earlier work and is not picked up again. */
const CARRY_OVER_MAX_AGE_MS = 100 * 24 * 60 * 60 * 1000;

export interface CommandRun {
  command: string;
  /** The line as it ran, when its spacing says something (line breaks, spaces inside quotes). */
  line?: string;
  /** Exit codes the line printed for its own parts (`npm test; echo "EXIT: $?"`). */
  printed?: Record<number, number>;
  /** What each command of its last pipe exited with. */
  stages?: number[];
  pipes?: number[][];
  exitCode: number | null;
  seq: number;
  /** The output said no tests ran: a pass that proves nothing. */
  noTests?: boolean;
}

export interface BrowserRun {
  url: string;
  seq: number;
}

export interface LedgerState {
  version: 1;
  contract: ImplementationContract;
  /** Orders edits, commands and browser checks: evidence counts only when its seq is after the edit it depends on. */
  seq: number;
  /** The seq of the last edit to each changed file, and of the last edit to anything. */
  editSeq: Record<string, number>;
  /** The moment the files the person kept after review were counted as changed (noteKept). */
  keptSeq?: number;
  lastEditSeq: number;
  commands: CommandRun[];
  browsers: BrowserRun[];
  /** The last successful use of each action tool. Absent in a ledger saved before it was kept. */
  actions?: Record<string, number>;
  /** The command that reproduces a bug, as declared with declare_work. */
  reproduction?: string;
  /** Why a bug could not be reproduced, shown in the result. Lifts the reproduction gate. */
  notReproducedBecause?: string;
  editHeld: boolean;
  /** The run was asked to declare its work. It is asked once. */
  declarationAsked?: boolean;
  completionHolds: number;
  /** Source changed and no check ran after it, when the evidence gate ran out of holds. Shown as a blocker. */
  unchecked?: string;
  /** A completion was accepted, so the ledger is not carried over to a later run. */
  completed: boolean;
  updatedAt: number;
}

export type MarkInput = {
  id?: unknown;
  /** Several requirements the same evidence proves, as a list. Read with id. */
  ids?: unknown;
  status?: unknown;
  reason?: unknown;
  evidence?: unknown;
  files?: unknown;
  /** Set by the tool, never by the model: the person asked for nothing to be run, so no check can be asked for. */
  nothingRuns?: boolean;
  /** Set by the tool, never by the model: this run only proposes, so no check can run on its edits. */
  proposing?: boolean;
};

export type DeclareInput = {
  kind?: unknown;
  requirements?: unknown;
  reproduce?: unknown;
  notReproducedBecause?: unknown;
};

export function normalizeCommand(command: string, root?: string | null): string {
  const plain = command.trim().replace(/\s+/g, ' ');
  // "cd <project> && npm test" and "npm test" are the same proof: models write the first and cite the second.
  for (const dir of root ? [root, `'${root}'`, `"${root}"`] : []) {
    if (plain.startsWith(`cd ${dir} && `)) return plain.slice(`cd ${dir} && `.length);
  }
  return plain;
}

function normalizePath(file: string): string {
  return file.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

function freshState(contract: ImplementationContract): LedgerState {
  return {
    version: 1,
    contract,
    seq: 0,
    editSeq: {},
    lastEditSeq: 0,
    commands: [],
    browsers: [],
    editHeld: false,
    completionHolds: 0,
    completed: false,
    updatedAt: Date.now(),
  };
}

export const workFile = (root: string, sessionId: string): string => projectStatePath(root, 'work', `${sessionId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'session'}.json`);

/** Why a requirement is not checked in a run that only proposes. */
/** Why a requirement stays unchecked when the person asked for nothing to be run. */
export const NOTHING_RUN = 'nothing was run, as you asked';
export const CHECKED_AFTER_KEEP = 'the project\u2019s checks run after you keep the change';

export class WorkTracker {
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    readonly state: LedgerState,
    private readonly file: string | null,
    private readonly root: string | null,
  ) {}

  /**
   * The tracker for a session. A ledger left by an interrupted run of the same plan and request is picked up again, so a
   * restart keeps what was met and proven; a finished run starts a new one. `root` null keeps it in memory (tests).
   */
  static async open(root: string | null, sessionId: string, fresh: ImplementationContract): Promise<WorkTracker> {
    const file = root ? workFile(root, sessionId) : null;
    if (file) {
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8')) as LedgerState;
        if (saved?.version === 1 && !saved.completed && saved.contract?.id === fresh.id && Date.now() - (saved.updatedAt ?? 0) < CARRY_OVER_MAX_AGE_MS) {
          return new WorkTracker(saved, file, root);
        }
      } catch {
        // No saved ledger, or it is unreadable: start fresh.
      }
    }
    return new WorkTracker(freshState(fresh), file, root);
  }

  get contract(): ImplementationContract {
    return this.state.contract;
  }

  /** Waits for pending saves; used by tests and before the process ends. */
  flush(): Promise<void> {
    return this.saving;
  }

  private save(): void {
    this.state.updatedAt = Date.now();
    if (!this.file) return;
    const file = this.file;
    const payload = JSON.stringify(this.state);
    this.saving = this.saving.then(() => writeFileAtomic(file, payload)).catch(() => undefined);
  }

  /**
   * The files the person kept after review are this request's changes. They were written outside any tool call, so citing one was
   * refused as "not a file this run changed", and the agent staged the person's files in git to get past it (2 January 2027).
   */
  noteKept(files: readonly string[]): void {
    if (!files.length) return;
    const s = this.state;
    s.seq += 1;
    for (const file of files) s.editSeq[normalizePath(file)] = s.seq;
    s.lastEditSeq = s.seq;
    s.keptSeq = s.seq;
    this.save();
  }

  /** Records what a finished tool call did. Returns true when the ledger changed, so the caller can show it. */
  observe(name: string, input: Record<string, unknown>, result: ToolExecutionResult, editedPaths: string[]): boolean {
    const s = this.state;
    let changed = false;
    if (EDIT_TOOLS.has(name) && !result.isError && editedPaths.length) {
      s.seq += 1;
      for (const file of editedPaths) s.editSeq[normalizePath(file)] = s.seq;
      s.lastEditSeq = s.seq;
      changed = true;
    }
    const ran = name === 'run_command' && result.command ? [{ command: result.command, exitCode: result.exitCode ?? null }] : name === 'run_validation_matrix' ? [...validationRuns(result.content), { command: name, exitCode: result.isError ? 1 : 0 }] : [];
    for (const { command, exitCode } of ran) {
      s.seq += 1;
      const line = command.trim();
      const known = normalizeCommand(command, this.root);
      const printed = name === 'run_command' ? printedCodes(line, result.content) : {};
      const noTests = name === 'run_command' && ranNoTests(result.content);
      s.commands = [...s.commands, { command: known, ...(line !== known && line.length <= 4_000 ? { line } : {}), ...(Object.keys(printed).length ? { printed } : {}), ...(name === 'run_command' && result.stages ? { stages: result.stages } : {}), ...(name === 'run_command' && result.pipes ? { pipes: result.pipes } : {}), exitCode, seq: s.seq, ...(noTests ? { noTests } : {}) }].slice(-COMMANDS_KEPT);
      changed = true;
    }
    if (name.startsWith('browser_') && !result.isError && typeof input.url === 'string' && input.url.trim()) {
      s.seq += 1;
      s.browsers = [...s.browsers, { url: input.url.trim(), seq: s.seq }].slice(-BROWSER_RUNS_KEPT);
      changed = true;
    }
    if (isAction(name) && !result.isError) {
      s.seq += 1;
      s.actions = { ...s.actions, [name]: s.seq };
      // Kept, but nothing on the checklist changed.
      this.save();
    } else if (changed) this.save();
    return changed;
  }

  /** declare_work: the kind of work, its requirements (only when the plan gives none), and the reproduction command. */
  declare(input: DeclareInput): string {
    const s = this.state;
    const contract = s.contract;
    const notes: string[] = [];
    if (typeof input.kind === 'string' && (TASK_KINDS as readonly string[]).includes(input.kind)) contract.taskKind = input.kind as TaskKind;
    else if (input.kind !== undefined) notes.push(`kind must be one of ${TASK_KINDS.join(', ')}; it was not recorded.`);
    if (typeof input.reproduce === 'string' && input.reproduce.trim()) s.reproduction = normalizeCommand(input.reproduce, this.root);
    if (typeof input.notReproducedBecause === 'string' && input.notReproducedBecause.trim()) s.notReproducedBecause = input.notReproducedBecause.trim();

    // Some models send the list as one text, a line each. It was dropped without a word, and every later mark failed.
    const given = typeof input.requirements === 'string' ? input.requirements.split('\n') : input.requirements;
    const texts = Array.isArray(given) ? given.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
    if (texts.length && contract.requirements.some((item) => item.source === 'plan_acceptance')) {
      notes.push('The approved plan\'s Acceptance section already lists the requirements, so the requirements given here were not added.');
    } else {
      for (const text of texts) {
        if (contract.requirements.some((item) => item.text.toLowerCase() === declaredRequirement(text, contract).text.toLowerCase())) continue;
        contract.requirements.push(declaredRequirement(text, contract));
      }
    }
    this.save();
    const lines = [
      `Work declared: kind ${contract.taskKind ?? 'not set'}.`,
      contract.requirements.length ? `Requirements: ${contract.requirements.map((item) => `${item.id} ${item.text}`).join('; ')}.` : 'No requirements recorded.',
      s.reproduction ? `Reproduction: \`${s.reproduction}\`.` : '',
      s.notReproducedBecause ? `Not reproduced because: ${s.notReproducedBecause}` : '',
      contract.taskKind === 'bug_fix' && !s.reproduction && !s.notReproducedBecause ? 'For a bug fix, name the command that reproduces it (reproduce), or say why it cannot be reproduced (notReproducedBecause).' : '',
      ...notes,
    ];
    return lines.filter(Boolean).join('\n');
  }

  /** Commands a claim cites that have not run since the files concerned were last edited. Two at most: a claim is no test run. */
  citedButNotRun(input: MarkInput): string[] {
    if (input.status !== 'met') return [];
    const cited = Array.isArray(input.evidence) ? input.evidence : [input.evidence];
    const files = Array.isArray(input.files) ? input.files.filter((file): file is string => typeof file === 'string').map(normalizePath) : [];
    const cutoff = this.cutoffFor(files);
    const commands = cited.flatMap((item) => (item && typeof item === 'object' && typeof (item as Record<string, unknown>).command === 'string' ? [String((item as Record<string, unknown>).command)] : []));
    return [...new Set(commands)].filter((command) => {
      const latest = commandResult(command, this.ran(), this.root);
      return command.trim() && (latest.state === 'never' || latest.state === 'hidden' || latest.seq <= cutoff);
    }).slice(0, 2);
  }

  /** mark_requirement for one id or several ("R1, R3") with the same evidence. Each is judged on its own. */
  mark(input: MarkInput): { ok: true; message: string } | { ok: false; error: string } {
    const ids = [input.id, input.ids].flatMap((value) => (Array.isArray(value) ? value : [value])).filter((id): id is string => typeof id === 'string').flatMap((id) => id.split(/[\s,]+/)).filter(Boolean);
    // With one requirement there is nothing to tell apart, so a mark that names none means that one.
    const only = this.state.contract.requirements.length === 1 ? this.state.contract.requirements[0]!.id : '';
    if (ids.length < 2) return this.markOne(ids[0] ?? only, input);
    const results = ids.map((id) => this.markOne(id, input));
    const said = results.map((result) => (result.ok ? result.message : result.error)).join('\n');
    return results.every((result) => result.ok) ? { ok: true, message: said } : { ok: false, error: said };
  }

  /** Met needs evidence this run proves; not_applicable needs a reason. Errors name what is missing, and what is there. */
  private markOne(id: string, input: MarkInput): { ok: true; message: string } | { ok: false; error: string } {
    const s = this.state;
    const requirement = s.contract.requirements.find((item) => item.id === id);
    if (!requirement) return { ok: false, error: `No requirement ${id || '(no id)'}. The ids are: ${s.contract.requirements.map((item) => item.id).join(', ') || 'none yet'}.` };
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (input.status === 'not_applicable' || input.status === 'unchecked') {
      const unchecked = input.status === 'unchecked';
      if (!reason) return { ok: false, error: `${id} needs a reason to be marked ${input.status}: say why ${unchecked ? 'it could not be checked in this run' : 'it does not apply to this change'}.` };
      requirement.status = input.status;
      requirement.reason = reason;
      requirement.evidence = [];
      this.touch();
      return { ok: true, message: unchecked ? `${id} marked not checked: ${reason}. The person is told it still needs checking.` : `${id} marked not applicable: ${reason}` };
    }
    if (input.status !== 'met') return { ok: false, error: `${id}: status must be met, unchecked or not_applicable.` };

    const files = Array.isArray(input.files) ? input.files.filter((file): file is string => typeof file === 'string').map(normalizePath) : [];
    const cutoff = this.cutoffFor(files);
    // One citation is often sent bare, not in a list (qwen3:4b, live): the proof is checked the same either way.
    const cited = Array.isArray(input.evidence) ? input.evidence : input.evidence && typeof input.evidence === 'object' ? [input.evidence] : [];
    // Files named beside a claim with no other evidence are the evidence it means.
    const citations = cited.length ? cited : files.map((file) => ({ file }));
    if (!citations.length && input.nothingRuns && this.state.lastEditSeq > 0) return this.markOne(id, { ...input, status: 'unchecked', reason: NOTHING_RUN });
    if (!citations.length) return { ok: false, error: `${id} needs evidence to be marked met: cite a command that exited 0 after your last edit, a file you changed, or a browser check you ran.${this.citable()}` };

    const proven: RequirementEvidence[] = [];
    const refused: string[] = [];
    for (const citation of citations as Array<Record<string, unknown>>) {
      const result = this.prove(citation, cutoff);
      if ('evidence' in result) proven.push(result.evidence);
      else refused.push(result.refused);
    }
    if (refused.length && input.nothingRuns && s.lastEditSeq > 0 && this.citedButNotRun(input).length) return this.markOne(id, { ...input, status: 'unchecked', reason: NOTHING_RUN });
    if (refused.length) return { ok: false, error: `${id} is not marked met. ${[...new Set(refused)].join(' ')}` };
    // A changed file proves a requirement only when it is not source code, or the project has no check to run: source needs a check that passed after the edit.
    const onlyFiles = proven.every((item) => item.kind === 'file' || item.kind === 'tool');
    const source = proven.find((item): item is Extract<RequirementEvidence, { kind: 'file' }> => item.kind === 'file' && !isNonCode(item.path));
    if (onlyFiles && source && this.root && workspaceHasValidationSync(this.root)) {
      // The check it would be sent to run may have passed already: then that run is the proof. Sent back, the model cited it in
      // prose, was refused again, and spent three replies on one mark (dls rebuild of 27 December 2026).
      const passed = this.checkPassedSince(Math.max(cutoff, source.seq));
      if (passed) (proven as RequirementEvidence[]).push(passed);
      else if (input.proposing) return this.markOne(id, { ...input, status: 'unchecked', reason: CHECKED_AFTER_KEEP });
      else if (input.nothingRuns) return this.markOne(id, { ...input, status: 'unchecked', reason: NOTHING_RUN });
      else return { ok: false, error: `${id} is not marked met. ${source.path} is source code, and this project has a check that can run (for example \`npm test\`). Run it after your last edit to ${source.path} and cite it as evidence, or mark ${id} unchecked with the reason.` };
    }
    // Files listed beside the evidence are part of the claim: "npm test passed", with README.md listed and no README.md on disk,
    // was taken as proof of a README that was never written (textkit run of 31 December 2026).
    const listed = this.absentOf(files);
    if (listed.length) return { ok: false, error: `${id} is not marked met. There is no ${listed.join(', ')} in the project. Write ${listed.length === 1 ? 'it' : 'them'}, then mark ${id} again.` };
    const absent = this.namedButAbsent(requirement.text);
    if (absent.length) {
      return { ok: false, error: `${id} is not marked met. It names ${absent.join(', ')}, and there is no such file. Do what it says at that path, even where another file would also do. If it cannot be done, mark ${id} unchecked with the reason, so the person is told.` };
    }
    requirement.status = 'met';
    requirement.reason = undefined;
    requirement.evidence = proven;
    this.touch();
    return { ok: true, message: `${id} marked met, proven by: ${proven.map(describeEvidence).join('; ')}.` };
  }

  /**
   * Files a requirement names that do not exist: work put in another file is not what was asked. One this run changed or
   * the last commit held is left out, since the requirement may be to delete or rename it.
   */
  private namedButAbsent(text: string): string[] {
    const named = [...text.matchAll(/(?<![\w@.:/~*-])(?:\.\/)?((?:[\w@.-]+\/)+[\w@.-]*\.[A-Za-z]\w{0,7})(?![\w/*])/g)].map((match) => normalizePath(match[1]!));
    // A document at the top of the project is named without a folder (README.md). Other bare names are left: "Node.js" is no file.
    const documents = [...text.matchAll(/(?<![\w@.:/~*-])(?:\.\/)?([\w-]+\.md)(?![\w/*])/g)].map((match) => match[1]!);
    return this.absentOf([...named, ...documents]);
  }

  private absentOf(files: string[]): string[] {
    const root = this.root;
    if (!root) return [];
    const edited = Object.keys(this.state.editSeq);
    return [...new Set(files)].filter((file) => {
      if (existsSync(path.join(root, file)) || edited.some((one) => one === file || one.endsWith(`/${file}`))) return false;
      if (spawnSync('git', ['cat-file', '-e', `HEAD:./${file}`], { cwd: root }).status === 0) return false;
      // A name without a folder may mean the file of that name in a package.
      return file.includes('/') || !spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', `:(glob)**/${file}`], { cwd: root }).stdout?.toString().trim();
    });
  }

  /** The latest recognised check (test, build, typecheck, lint) shown to pass after `seq`. */
  private checkPassedSince(seq: number): Extract<RequirementEvidence, { kind: 'command' }> | null {
    for (const command of provenCommands(this.ran(), seq, this.root, Infinity)) {
      if (!isRecognisedCheckCommand(command)) continue;
      const latest = commandResult(command, this.ran(), this.root);
      if (latest.state === 'passed' && latest.seq > seq) return { kind: 'command', command, seq: latest.seq };
    }
    return null;
  }

  private cutoffFor(files: string[]): number {
    const s = this.state;
    if (!files.length) return s.lastEditSeq;
    return Math.max(0, ...files.map((file) => s.editSeq[file] ?? 0));
  }

  private prove(citation: Record<string, unknown>, cutoff: number): { evidence: RequirementEvidence } | { refused: string } {
    const s = this.state;
    if (typeof citation.command === 'string') {
      const command = normalizeCommand(citation.command, this.root);
      const latest = commandResult(citation.command, this.ran(), this.root);
      if (latest.state === 'passed' && latest.seq > cutoff) return { evidence: { kind: 'command', command: latest.ranAs ?? command, seq: latest.seq } };
      const proven = provenCommands(this.ran(), cutoff, this.root);
      const instead = proven.length ? ` Shown to exit 0 since then: ${proven.map((item) => `\`${item}\``).join(', ')}.` : ' No command has been shown to exit 0 since the last edit.';
      if (latest.state === 'never') return { refused: `No run of \`${command}\` is recorded in this run.${instead}${this.citable()}` };
      if (latest.state === 'failed') return { refused: `The last run of \`${command}\` exited ${latest.exitCode ?? 'with no exit code'}, not 0. If what failed has nothing to do with this requirement, run a narrower command that shows only this one.` };
      if (latest.state === 'no_tests') return { refused: `\`${command}\` ran no tests (its output says so), so a pass proves nothing. Run the tests that cover this change.` };
      if (latest.state === 'hidden') return { refused: `\`${command}\` ran inside \`${latest.line.slice(0, 200)}\`, whose exit code does not say whether it passed: a ";", "|" or "||" after it hides that. Run it on its own, or join commands with "&&".` };
      return { refused: `\`${command}\` has not run since the last edit to the files concerned.${instead}` };
    }
    if (typeof citation.tool === 'string') {
      const tool = citation.tool.trim();
      const seq = s.actions?.[tool];
      if (seq !== undefined) return { evidence: { kind: 'tool', tool, seq } };
      return { refused: isAction(tool) ? `${tool} has not succeeded in this run.` : `${tool} cannot be cited as an action. For a change or a check, cite the command that passed or the file.` };
    }
    if (typeof citation.file === 'string') {
      const file = normalizePath(citation.file);
      const seq = s.editSeq[file];
      if (seq === undefined) return { refused: `${file} is not a file this run changed. To show it was left alone, run \`git diff --exit-code -- ${file}\` and cite that.` };
      return { evidence: { kind: 'file', path: file, seq } };
    }
    if (typeof citation.browser === 'string') {
      const url = citation.browser.trim();
      const latest = [...s.browsers].reverse().find((run) => run.url === url || run.url.startsWith(url) || url.startsWith(run.url));
      if (!latest) return { refused: `No browser check of ${url} is recorded in this run.` };
      if (latest.seq <= cutoff) return { refused: `The browser check of ${url} came before the last edit.` };
      return { evidence: { kind: 'browser', url: latest.url, seq: latest.seq } };
    }
    return { refused: 'Evidence must name a command, a file, a browser url or a tool.' };
  }

  /** The actions this run took that can be cited, for a claim that has no command to show. */
  private citable(): string {
    const names = Object.keys(this.state.actions ?? {});
    return names.length ? ` Where the action itself was asked for, cite {tool}: ${names.join(', ')}.` : '';
  }

  /**
   * The gate before a bug fix's first source edit: held once, with the way on in the text. Returns the hold, or null to let
   * the edit through.
   */
  editHold(name: string, editedPaths: string[], message = ''): string | null {
    const s = this.state;
    // Changing code that exists is where the kind of work matters: a bug has to be seen failing before it is fixed. New files are
    // not held, because their text would have to be sent again; their requirements are asked for at completion.
    if (EDIT_TOOLS.has(name) && name !== 'create_files' && !this.declared() && !s.declarationAsked && editedPaths.some((file) => !isTestPath(file) && !isNonCode(file)) && !isNamedSingleEdit(editedPaths, message)) {
      s.declarationAsked = true;
      this.save();
      // A run may have been given a question or a greeting. Before the first change is the moment to look at the words again.
      const asked = message.trim().slice(0, 1_000);
      const wanted = asked
        ? `The person's message: "${asked}"\nIf that message, read with the conversation before it, asks for no change to the files, do not edit: call attempt_completion with the answer, and name what you noticed. If it does ask for this change: `
        : '';
      return `Held once: declare the work first. ${wanted}${DECLARE_FIRST} Then send this edit again; it goes through.`;
    }
    if (!EDIT_TOOLS.has(name) || s.contract.taskKind !== 'bug_fix' || s.editHeld || s.notReproducedBecause) return null;
    if (this.reproductionFailed()) return null;
    if (!editedPaths.some((file) => !isTestPath(file))) return null;
    s.editHeld = true;
    this.save();
    const first = s.reproduction
      ? `Run \`${s.reproduction}\` and let it fail, so the bug is on record.`
      : 'Name the command that reproduces the bug with declare_work (reproduce), then run it and let it fail.';
    return `Held once: this is a bug fix and no failing run of its reproduction is recorded yet. ${first} If it cannot be reproduced, say why with declare_work (notReproducedBecause). Repeating this edit goes through.`;
  }

  private reproductionFailed(): boolean {
    const s = this.state;
    if (!s.reproduction) return false;
    const command = s.reproduction;
    return this.ran().some((run) => run.exitCode !== null && commandResult(command, [run], this.root).state === 'failed');
  }

  /**
   * The gate on a successful completion: open requirements and an unpassed reproduction hold it, twice at most. Returns the
   * message to send back, or null to let the completion through (the blockers then go to the supervisor).
   */
  completionHold(success: boolean, proposing = false, summary = '', nothingRuns = false): string | null {
    if (!success) return null;
    const s = this.state;
    if (!this.declared() && !s.declarationAsked && Object.entries(s.editSeq).some(([file, seq]) => seq !== s.keptSeq && !isNonCode(file))) {
      s.declarationAsked = true;
      this.save();
      return `Cannot complete yet: declare the work first. ${DECLARE_FIRST} Then close each requirement with mark_requirement and call attempt_completion again.`;
    }
    // A proposal is not on disk, so no command can show it works until the person keeps it. Asking the model to prove or sort each
    // requirement here cost four replies and 100 of 194 seconds on a two-file change (30 December 2026), and every one ended
    // "not checked" anyway. They are recorded as that, the person sees them, and the check after Keep does the proving.
    if (proposing && Object.keys(s.editSeq).length) {
      for (const item of s.contract.requirements) if (item.status === 'open') Object.assign(item, { status: 'unchecked', reason: CHECKED_AFTER_KEEP, evidence: [] });
      this.touch();
    }
    // Asked to run nothing, no check can show it either: the same holds, and the person is told why.
    if (nothingRuns && !proposing && s.lastEditSeq > 0) {
      for (const item of s.contract.requirements) if (item.status === 'open') Object.assign(item, { status: 'unchecked', reason: NOTHING_RUN, evidence: [] });
      this.touch();
    }
    const problems = [...this.problems(proposing, nothingRuns), ...(proposing ? [] : this.claimedButAbsent(summary))];
    if (!problems.length || this.state.completionHolds >= MAX_COMPLETION_HOLDS) return null;
    this.state.completionHolds += 1;
    this.save();
    return `Cannot complete yet. These are still open:\n${problems.map((problem) => `- ${problem}`).join('\n')}\nFor each requirement, run the check that proves it, then call mark_requirement with that evidence, or with status unchecked (it applies, but this run cannot check it) or not_applicable, and a reason. Then call attempt_completion again. After ${MAX_COMPLETION_HOLDS} holds the run finishes as needs review and lists what is still open.`;
  }

  /** What the run finishes with open: shown to the person as blockers, so the verdict is needs_review. */
  blockers(): string[] {
    const unchecked = this.state.contract.requirements.filter((item) => item.status === 'unchecked').map((item) => `Not checked: ${item.text}${item.reason ? ` (${item.reason})` : ''}`);
    const edits = this.state.unchecked ? [`Not checked: ${this.state.unchecked}`] : [];
    return [...this.problems().map((problem) => `Still open at completion: ${problem}`), ...unchecked, ...edits];
  }

  /** The unchecked source edits left by the evidence gate, or null once a check ran after them. */
  setUnchecked(reason: string | null): void {
    if ((this.state.unchecked ?? null) === reason) return;
    this.state.unchecked = reason ?? undefined;
    this.save();
  }

  /** Text added to the completion summary, so the person sees why a bug was not reproduced first. */
  summaryNote(): string {
    const s = this.state;
    return s.contract.taskKind === 'bug_fix' && s.notReproducedBecause ? `Not reproduced before the fix: ${s.notReproducedBecause}` : '';
  }

  markCompleted(): void {
    this.state.completed = true;
    this.save();
  }

  private ran(): RanLine[] {
    return this.state.commands.map((run) => ({ line: run.line ?? run.command, exitCode: run.exitCode, seq: run.seq, printed: run.printed, stages: run.stages, pipes: run.pipes, noTests: run.noTests }));
  }

  private declared(): boolean {
    return Boolean(this.state.contract.taskKind) || this.state.contract.requirements.length > 0;
  }

  /** Files the closing words say were written that are not there. */
  private claimedButAbsent(summary: string): string[] {
    const claimed = [...summary.matchAll(/\b(?:created|added|wrote|written)\s+(?:a |an |the |new )*`?((?:[\w@.-]+\/)*[\w@-][\w@.-]*\.[A-Za-z]\w{0,7})`?(?![\w/])/giu)]
      // "I have not created a README.md" and "you could add notes.md" claim nothing.
      .filter((match) => !/\b(?:not|never|no|without|cannot|could|would|should|can|may|might|if|to be|was already|already)\b|n't\b/iu.test(summary.slice(0, match.index).split(/[.;:!?]\s|\n/).at(-1)!))
      .map((match) => normalizePath(match[1]!));
    return this.absentOf(claimed).filter((file) => file.includes('/') || /\.(?:md|txt|json|ya?ml|toml|html|css|csv|sh|py)$/iu.test(file)).map((file) => `Your summary says ${file} was written, and there is no such file. Write it, or correct the summary.`);
  }

  private problems(proposing = false, nothingRuns = false): string[] {
    const s = this.state;
    const out = s.contract.requirements.filter((item) => item.status === 'open').map((item) => `${item.id}: ${item.text}`);
    if (!proposing) for (const item of s.contract.requirements) if (item.status === 'met') out.push(...this.namedButAbsent(item.text).map((file) => `${item.id}: it names ${file}, and there is no such file.`));
    const gap = proposing || nothingRuns ? null : this.reproductionGap();
    if (gap) out.push(gap);
    return out;
  }

  /** The declared reproduction, when its run after the last edit is still missing: the harness runs it, not the agent. */
  reproductionToRerun(): string | null {
    return this.reproductionGap() === null ? null : this.state.reproduction ?? null;
  }

  private reproductionGap(): string | null {
    const s = this.state;
    if (s.contract.taskKind !== 'bug_fix' || !s.reproduction || s.notReproducedBecause || s.lastEditSeq === 0) return null;
    const command = s.reproduction;
    const passed = this.ran().some((run) => run.seq > s.lastEditSeq && commandResult(command, [run], this.root).state === 'passed');
    return passed ? null : `The reproduction \`${s.reproduction}\` has to exit 0 after the last edit, to show the bug is fixed.`;
  }

  private touch(): void {
    this.state.contract.updatedAt = Date.now();
    this.save();
  }
}

/** For a helper's brief: the run's open requirements under the ids the plan, the todo list and the ledger use. */
export function requirementsBrief(contract: ImplementationContract | undefined): string {
  const open = contract?.requirements.filter((item) => item.status === 'open') ?? [];
  if (!open.length) return '';
  return `Requirements of the run this subtask serves (ids as in the plan): ${open.map((item) => `${item.id} ${item.text}`).join('; ')}. Say which ids your work covers in your report.`;
}

function describeEvidence(evidence: RequirementEvidence): string {
  if (evidence.kind === 'command') return `\`${evidence.command}\` exited 0`;
  if (evidence.kind === 'file') return `the change to ${evidence.path}`;
  if (evidence.kind === 'tool') return `${evidence.tool}, used in this run`;
  return `the browser check of ${evidence.url}`;
}
