import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProviderSession } from '@/lib/agent/providers';
import { writeFileAtomic } from '../atomicWrite';
import { testsAllSkipped, testsFailedInOutput, ranNoTests } from '../checkCommands';
import { askedForPassingTests, goalChecklist } from '../goalJudge';
import { tellsOfPastRun } from './demandShape';
import { loadGoal, updateGoal, type GoalRecord } from '../goalStore';
import { loadMission } from '../missionStore';
import { noChecksAsked } from '../independentTests/skipRule';
import { listRepositoryFiles } from '../repoMap';
import type { TerminalCommand } from '../terminalPolicy';
import type { CodeAgentContext } from '../tools/context';
import { markPreExistingFailures, NOT_FROM_THIS_RUN } from '../validationBaseline';
import { projectStatePath } from '../../projectStateDir';
import { copiesInUse, copySourcesForCheck, failureFromLeftOut, stoppedBySandbox } from './checkCopy';
import { ValidationRunner, type ValidationRunResult } from '../validationRunner';
import { MISSION_DIR, missionFileName, readMission, renderMission, type GoalMission, type MissionCheck, type MissionItem } from './document';

const CHECK_LIMIT_MS = 10 * 60_000;
/** As much as is kept of a check that failed (checkOutput.ts), with its first line. */
const OUTPUT_CHARS = 4_500;
const ROUNDS_KEPT = 200;
const MAX_CHECKS = 20;
const FREEZE_MAX = 200_000;
const RUNNER_CONFIGS = ['vitest.config.ts', 'vitest.config.js', 'vitest.config.mts', 'jest.config.js', 'jest.config.ts', 'pytest.ini', 'pyproject.toml'];

export interface CheckOutcome {
  /** What to send back to the agent; empty when nothing of its own fails. */
  problem: string;
  failed: string[];
  /** Checks that ran no test, or only skipped ones: they show nothing, so they are not a pass. */
  shows: string[];
  /** Checks that failed before this goal's run too. Excused, and listed, unless the person's words ask for them to pass. */
  excused: string[];
  /** Whether the person's words ask for the tests to pass, and the words that say so. Asked only when a check needed it. */
  askedForTests: boolean;
  askedQuote: string | null;
}

type Goal = Pick<GoalRecord, 'sessionId' | 'runId'>;
type Runner = Pick<ValidationRunner, 'detectValidationCommands' | 'runValidationCommands'>;

const shell = (root: string, command: string): TerminalCommand => ({ kind: 'script', command: 'bash', args: ['-c', command], cwd: root, reason: 'A check of the mission.', timeoutMs: CHECK_LIMIT_MS, maxTimeoutMs: CHECK_LIMIT_MS });
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

async function isFile(root: string, rel: string): Promise<boolean> {
  const stat = await fs.lstat(path.join(root, rel)).catch(() => null);
  return Boolean(stat?.isFile());
}

/** Files a check reads: the package script, a path named in the command, and the runner config when the check is a test. */
async function filesBehind(root: string, command: string): Promise<string[]> {
  const files = new Set<string>();
  const folder = /^cd (\S+) && /.exec(command)?.[1];
  const pkg = folder ? `${folder}/package.json` : 'package.json';
  if (/^(?:cd \S+ && )?(?:npm|pnpm|yarn|bun)\b/.test(command) && (await isFile(root, pkg))) files.add(pkg);
  for (const token of command.split(/\s+/)) {
    const cleaned = token.replace(/^['"]|['"]$/g, '');
    if (!cleaned || cleaned.startsWith('-') || cleaned.includes('..') || cleaned.includes('\0')) continue;
    const rel = folder && !cleaned.includes('/') && !cleaned.startsWith('.') ? `${folder}/${cleaned}` : cleaned;
    if (rel.startsWith('.codoptic/') || path.isAbsolute(rel)) continue;
    if (await isFile(root, rel)) files.add(rel);
  }
  if (/\b(vitest|jest|pytest)\b/.test(command) || /(?:npm|pnpm|yarn|bun) (?:run )?test\b/.test(command)) {
    for (const name of RUNNER_CONFIGS) {
      const rel = folder ? `${folder}/${name}` : name;
      if (await isFile(root, rel)) files.add(rel);
    }
  }
  return [...files];
}

/** What `npm run test` stands for in the package.json of the folder it runs in. */
async function scriptBehind(root: string, command: string): Promise<string | undefined> {
  const match = /^(?:cd (\S+) && )?(?:npm|pnpm|yarn|bun) (?:run )?([\w:.-]+)/.exec(command);
  if (!match) return undefined;
  const text = await fs.readFile(path.join(root, match[1] ?? '.', 'package.json'), 'utf8').catch(() => '');
  try {
    return (JSON.parse(text) as { scripts?: Record<string, string> }).scripts?.[match[2]!];
  } catch {
    return undefined;
  }
}

/** The mission of one goal in one run: the document, its checks and its rounds. */
export class Mission {
  private roundBegan = Date.now();
  private checkedAt = '';
  private outcome: CheckOutcome = { problem: '', failed: [], shows: [], excused: [], askedForTests: false, askedQuote: null };
  /** The answer on whether the person asks for passing tests, once it is known (kept on the mission record too). */
  private passing: { asks: boolean; quote: string | null } | null = null;
  private session?: ProviderSession;
  /** The person's words for this goal: the condition and the request. */
  private words = '';
  /** What the person changed in the document, until the agent has been told. */
  private news = '';
  private readonly baselines = new Map<string, ValidationRunResult>();

  private constructor(private readonly ctx: CodeAgentContext, private readonly goal: Goal, private readonly runner: Runner) {}

  /**
   * Opens the goal's mission, and writes it when it has none yet: what counts as done, the project's own checks, and the file. It
   * runs before the first change. A goal whose list could not be drawn up (no model answered) still gets its document.
   */
  static async open(ctx: CodeAgentContext, goal: GoalRecord, input: { session: ProviderSession; prompt: string; signal?: AbortSignal; doneWhen?: string[]; runner?: Runner }): Promise<Mission> {
    const mission = new Mission(ctx, goal, input.runner ?? new ValidationRunner());
    mission.session = input.session;
    mission.words = `${goal.condition}\n${input.prompt}`;
    if (goal.mission) {
      await mission.readEdits();
      await mission.freezeChecks();
      return mission;
    }
    const files = await listRepositoryFiles(ctx.root).catch(() => [] as string[]);
    const [listed, checks] = await Promise.all([
      goal.checklist ?? goalChecklist(input.session, { condition: goal.condition, request: input.prompt, projectFiles: files }, input.signal).catch(() => null),
      mission.projectChecks(),
    ]);
    if (input.signal?.aborted) return mission;
    // What the agent named comes on top of what the person's words ask for, never in its place.
    const doneWhen = [...(listed ?? []), ...(input.doneWhen ?? []).filter((item) => !listed?.some((other) => same(other, item)))];
    const file = await mission.newFile(goal);
    await mission.change((record, own) => {
      if (doneWhen.length) record.checklist ??= doneWhen;
      Object.assign(own, { file, checks });
    });
    await mission.freezeChecks();
    return mission;
  }

  private async projectChecks(): Promise<MissionCheck[]> {
    const found = await this.runner.detectValidationCommands(this.ctx.root).catch(() => [] as TerminalCommand[]);
    const checks: MissionCheck[] = [];
    for (const item of found) {
      const folder = path.relative(this.ctx.root, item.cwd ?? this.ctx.root);
      const command = `${folder ? `cd ${folder} && ` : ''}${[item.command, ...item.args].join(' ')}`;
      if (checks.some((check) => check.command === command)) continue;
      const script = await scriptBehind(this.ctx.root, command);
      checks.push({ command, by: 'project', ...(script ? { script } : {}) });
    }
    return checks.slice(0, MAX_CHECKS);
  }

  private async newFile(goal: GoalRecord): Promise<string | undefined> {
    const parent = await fs.lstat(path.join(this.ctx.root, '.codoptic')).catch(() => null);
    // A link could lead the file out of the project.
    if (parent && !parent.isDirectory()) return undefined;
    const name = missionFileName(goal.condition, goal.createdAt);
    for (let n = 1; n < 100; n += 1) {
      const file = `${MISSION_DIR}/${name}${n > 1 ? `-${n}` : ''}.md`;
      if (!(await fs.lstat(path.join(this.ctx.root, file)).catch(() => null))) return file;
    }
    return undefined;
  }

  /** Changes the goal's record and writes the document from it. */
  private async change(apply: (record: GoalRecord, own: GoalMission) => void): Promise<GoalRecord | null> {
    const session = await loadMission(this.ctx.root, this.goal.sessionId).catch(() => null);
    let text = '';
    const record = await updateGoal(this.goal.sessionId, (current) => {
      if (current.runId !== this.goal.runId) return;
      const own = (current.mission ??= { checks: [], outOfScope: [], items: [], rounds: [], roundCount: 0 });
      apply(current, own);
      text = renderMission({
        condition: current.condition, createdAt: current.createdAt, status: current.status, doneWhen: current.checklist ?? [], mission: own,
        examples: (current.points ?? []).map((point) => point.requirement), decisions: session?.decisions ?? [],
      });
      own.written = text;
    });
    if (record?.mission?.file && text) {
      const target = path.join(this.ctx.root, record.mission.file);
      await fs.mkdir(path.dirname(target), { recursive: true }).then(() => writeFileAtomic(target, text)).catch((error) => console.warn('[mission] the document was not written:', error instanceof Error ? error.message : error));
    }
    return record;
  }

  private async own(): Promise<{ record: GoalRecord; own: GoalMission } | null> {
    const record = await loadGoal(this.goal.sessionId);
    return record?.mission && record.runId === this.goal.runId ? { record, own: record.mission } : null;
  }

  private async onDisk(own: GoalMission): Promise<string | null> {
    return own.file ? fs.readFile(path.join(this.ctx.root, own.file), 'utf8').catch(() => null) : null;
  }

  /** What the person changed in the file since it was last written. They may do anything to the three lists they own. */
  async readEdits(): Promise<void> {
    const now = await this.own();
    const text = now && (await this.onDisk(now.own));
    if (!now || text === null || text === now.own.written) return;
    const edited = readMission(text);
    const before = now.own.written ? readMission(now.own.written) : null;
    if (!edited || !before || JSON.stringify(edited) === JSON.stringify(before)) return;
    const scripts = new Map(await Promise.all(edited.checks.map(async (command) => [command, await scriptBehind(this.ctx.root, command)] as const)));
    await this.change((record, own) => {
      if (JSON.stringify(edited.doneWhen) !== JSON.stringify(before.doneWhen)) {
        // A line cut short on the page is the longer one in the record, unless the person rewrote it.
        const was = new Map(before.doneWhen.map((item, index) => [item, record.checklist?.[index] ?? item] as const));
        record.checklist = edited.doneWhen.map((item) => was.get(item) ?? item);
        own.unmet = undefined;
      }
      own.checks = edited.checks.slice(0, MAX_CHECKS).map((command) => own.checks.find((check) => check.command === command) ?? { command, by: 'person' as const, ...(scripts.get(command) ? { script: scripts.get(command)! } : {}) });
      own.outOfScope = edited.outOfScope;
    });
    this.checkedAt = '';
    await this.freezeChecks();
    const [added, gone] = [edited, before].map((mine, index, both) => (['doneWhen', 'checks', 'outOfScope'] as const).flatMap((key) => mine[key].filter((item) => !both[1 - index]![key].includes(item)).map((item) => `- ${{ doneWhen: 'Done when', checks: 'Check', outOfScope: 'Out of scope' }[key]}: ${item}`)));
    this.news = `The person changed the mission document. This holds now.${added!.length ? `\nAdded:\n${added!.join('\n')}` : ''}${gone!.length ? `\nTaken out:\n${gone!.join('\n')}` : ''}`;
  }

  takeNews(): string {
    const news = this.news;
    this.news = '';
    return news;
  }

  /** True when this path is a file a check reads, frozen when the check was agreed. */
  async holds(filePath: string): Promise<boolean> {
    const own = (await this.own())?.own;
    return Boolean(own?.frozen?.[filePath]);
  }

  /** Snapshot the files each check reads. Called when the mission opens and when its checks change. */
  private async freezeChecks(): Promise<void> {
    const now = await this.own();
    if (!now) return;
    const frozen: NonNullable<GoalMission['frozen']> = {};
    const kept = now.own.frozen ?? {};
    for (const check of now.own.checks) {
      for (const file of await filesBehind(this.ctx.root, check.command)) {
        if (frozen[file]) continue;
        if (kept[file]) {
          frozen[file] = kept[file]!;
          continue;
        }
        const body = await fs.readFile(path.join(this.ctx.root, file), 'utf8').catch(() => null);
        if (body === null || body.length > FREEZE_MAX) continue;
        frozen[file] = { hash: digest(body), body };
      }
    }
    await this.change((_record, own) => {
      own.frozen = frozen;
    });
  }

  /**
   * A frozen check file this work changed is put back. A change by someone else becomes the new freeze.
   * Returns what to tell the agent, or null when nothing of its own moved.
   */
  private async holdFrozen(): Promise<string | null> {
    const now = await this.own();
    const frozen = now?.own.frozen;
    if (!now || !frozen) return null;
    const putBack: string[] = [];
    const taken: Record<string, { hash: string; body: string }> = {};
    for (const [file, snap] of Object.entries(frozen)) {
      const body = await fs.readFile(path.join(this.ctx.root, file), 'utf8').catch(() => null);
      if (body === snap.body) continue;
      if (this.ctx.ledger.has(file) || body === null) {
        await fs.mkdir(path.dirname(path.join(this.ctx.root, file)), { recursive: true }).catch(() => undefined);
        await writeFileAtomic(path.join(this.ctx.root, file), snap.body).catch(() => undefined);
        putBack.push(file);
      } else if (body.length <= FREEZE_MAX) {
        taken[file] = { hash: digest(body), body };
      }
    }
    if (Object.keys(taken).length) {
      await this.change((_record, own) => {
        own.frozen = { ...own.frozen, ...taken };
      });
    }
    return putBack.length ? `This work changed ${putBack.join(', ')}, which a check reads, and ${putBack.length === 1 ? 'it was' : 'they were'} put back. Do not loosen a check: fix the work so the check passes as it is.` : null;
  }

  /** The document is not the agent's to rewrite. Called after each command it ran: a command can write what the edit tools refuse. */
  async guard(): Promise<string | null> {
    const notes = [await this.holdFrozen()];
    const now = await this.own();
    if (now?.own.file && now.own.written) {
      const text = await this.onDisk(now.own);
      if (text !== now.own.written) {
        await writeFileAtomic(path.join(this.ctx.root, now.own.file), now.own.written).catch(() => undefined);
        notes.push(`This command changed the mission document ${now.own.file}, and it was put back. Add to it with the mission tool; only the person removes or loosens what is there.`);
      }
    }
    const said = notes.filter(Boolean).join('\n');
    return said || null;
  }

  /**
   * Runs the mission's checks, all of them, and says what fails because of this work. `mark` says what the project looks like now: the
   * same project is not checked twice.
   */
  async check(mark: string, signal?: AbortSignal): Promise<CheckOutcome> {
    await this.readEdits();
    const held = await this.holdFrozen();
    if (held) this.checkedAt = '';
    const now = await this.own();
    if (!now || (mark && mark === this.checkedAt)) return this.outcome;
    const problems: string[] = held ? [held] : [];
    const failed: string[] = [];
    const shows: string[] = [];
    const excused: string[] = [];
    const results = new Map<string, MissionCheck['last']>();
    const scripts = new Map<string, string>();
    for (const check of now.own.checks) {
      if (signal?.aborted) return this.outcome;
      const script = check.script ? await scriptBehind(this.ctx.root, check.command) : undefined;
      if (check.script && script !== check.script) {
        const folder = /^cd (\S+) && /.exec(check.command)?.[1];
        if (this.ctx.ledger.has(folder ? `${folder}/package.json` : 'package.json')) {
          failed.push(check.command);
          results.set(check.command, { at: Date.now(), result: 'not run' });
          problems.push(`\`${check.command}\` was agreed when it ran \`${check.script}\`. It now ${script ? `runs \`${script}\`` : 'is gone from package.json'}. Put it back, or ask the person whether it may change.`);
          continue;
        }
        // Changed by someone else: that is how the project is checked now.
        if (script) scripts.set(check.command, script);
      }
      // The person asked for nothing to be run: the check is left, and the goal is judged on what can be read.
      if (noChecksAsked(this.ctx.personSaid)) {
        results.set(check.command, { at: Date.now(), result: 'not run' });
        continue;
      }
      const command = shell(this.ctx.root, check.command);
      const run = async () => (await this.runner.runValidationCommands(this.ctx.root, this.ctx.runId, [command], signal))[0];
      await this.ctx.emit({ type: 'agent_status', status: { id: `status:${this.ctx.runId}:goal`, title: `Checking: ${check.command}`, phase: 'goal_check', status: 'running', createdAt: Date.now() } });
      let result = await run();
      if (signal?.aborted) return this.outcome;
      // Blocked, waiting for an approval, or nothing came back: it proved nothing, so it does not count as passed.
      if (!result || result.status === 'skipped') {
        failed.push(check.command);
        results.set(check.command, { at: Date.now(), result: 'not run' });
        problems.push(`\`${check.command}\` could not be run, so it shows nothing: ${result?.output.slice(-600) || 'no result came back.'}`);
        continue;
      }
      // `npm test | tail` ends well whatever the tests did.
      if (result.status === 'passed' && (testsFailedInOutput(result.output) || ranNoTests(result.output))) result = { ...result, status: 'failed' };
      // Every test skipped, or none run: the command exits 0 and proves nothing, so it is not a pass (a skipped test beside passing ones is fine).
      if (result.status === 'passed' && testsAllSkipped(result.output)) {
        this.ctx.goalEvidence?.note({ name: 'run_command', input: { command: check.command, by: 'Codoptic, a check of the mission' } }, { content: result.output.slice(-OUTPUT_CHARS), isError: false }, this.ctx.ledger);
        shows.push(check.command);
        results.set(check.command, { at: Date.now(), result: 'not run' });
        continue;
      }
      if (result.status === 'failed') {
        result = (await markPreExistingFailures({ root: this.ctx.root, results: [result], commands: [command], ledger: this.ctx.ledger, runCommand: run, cache: this.baselines, signal }))[0]!;
      }
      const output = result.output.length > OUTPUT_CHARS ? `…${result.output.slice(-OUTPUT_CHARS)}` : result.output;
      this.ctx.goalEvidence?.note({ name: 'run_command', input: { command: check.command, by: 'Codoptic, a check of the mission' } }, { content: output, isError: result.status === 'failed' }, this.ctx.ledger);
      if (result.preExisting && ranNoTests(result.output)) {
        shows.push(check.command);
        results.set(check.command, { at: Date.now(), result: 'not run' });
      } else if (result.preExisting && !(await this.passingTests(signal)).asks) {
        // Failing before this goal began, and the person did not ask for passing tests: excused, and listed in the final message.
        excused.push(check.command);
        results.set(check.command, { at: Date.now(), result: 'failed before too' });
      } else if (result.preExisting || result.status === 'failed') {
        // The person asked for passing tests, so a failure that was there before counts too.
        failed.push(check.command);
        results.set(check.command, { at: Date.now(), result: 'failed' });
        // "Not caused by them" beside "your words ask for it to pass" read as permission to leave it: an agent that knew the fix reported it and stopped.
        const said = output.replace(`${NOT_FROM_THIS_RUN}\n\n`, '');
        problems.push(`\`${check.command}\` fails${result.preExisting ? '. It failed before this goal began too, and the request asks for it to pass, so fixing it is part of this goal' : ''}:\n${said}`);
      } else {
        results.set(check.command, { at: Date.now(), result: result.status === 'passed' ? 'passed' : 'not run' });
      }
    }
    // A baseline puts the run's files back, including a check file this work loosened. Freeze holds again after that.
    const heldAgain = await this.holdFrozen();
    if (heldAgain && !problems.includes(heldAgain)) problems.unshift(heldAgain);
    await this.change((_record, own) => {
      for (const check of own.checks) {
        check.last = results.get(check.command) ?? check.last;
        if (scripts.has(check.command)) check.script = scripts.get(check.command)!;
      }
    });
    // The answer is asked for only when a check showed nothing, or failed before the goal (above); otherwise it is not needed.
    const asked = shows.length && !signal?.aborted ? await this.passingTests(signal) : this.passing;
    this.checkedAt = mark;
    this.outcome = { problem: problems.join('\n\n'), failed, shows, excused, askedForTests: asked?.asks ?? false, askedQuote: asked?.quote ?? null };
    return this.outcome;
  }

  /**
   * Runs the mission's checks beside the work, while the agent keeps working (W1). They run in a copy of the sources, so nothing in the
   * project is written: no frozen file is put back and the agent is not stopped. Only the checks' last results are kept. `ran` is false
   * when nothing could be checked (no checks, the person asked for nothing to run, or the project is too large to copy).
   */
  async watchCheck(signal?: AbortSignal): Promise<{ ran: boolean; failed: string[]; passed: string[]; notRun: string[]; unchecked: string[] }> {
    const none = { ran: false, failed: [], passed: [], notRun: [], unchecked: [] };
    const now = await this.own();
    if (!now || !now.own.checks.length || noChecksAsked(this.ctx.personSaid)) return none;
    const dest = projectStatePath(this.ctx.root, 'checks', `beside-${this.ctx.runId.replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now()}`);
    if (!(await copySourcesForCheck(this.ctx.root, dest))) return none;
    copiesInUse.add(dest);
    try {
      // The frozen files are what the checks must read: the copy holds them as they were agreed, whatever the agent did to the project.
      for (const [file, snap] of Object.entries(now.own.frozen ?? {})) {
        await fs.mkdir(path.dirname(path.join(dest, file)), { recursive: true }).catch(() => undefined);
        await fs.writeFile(path.join(dest, file), snap.body).catch(() => undefined);
      }
      const failed: string[] = [];
      const passed: string[] = [];
      const notRun: string[] = [];
      const unchecked: string[] = [];
      const results = new Map<string, NonNullable<MissionCheck['inCopy']>>();
      for (const check of now.own.checks) {
        if (signal?.aborted) return none;
        const [result] = await this.runner.runValidationCommands(dest, this.ctx.runId, [shell(dest, check.command)], signal);
        if (signal?.aborted) return none;
        const at = Date.now();
        const output = result?.output ?? '';
        if (!result || result.status === 'skipped' || testsAllSkipped(output) || ranNoTests(output)) {
          notRun.push(check.command);
          results.set(check.command, { at, result: 'not run' });
        } else if (result.status === 'failed' || testsFailedInOutput(output)) {
          // The copy leaves out .env, .git and build folders, and may not write into the project. A failure from either says nothing about the work.
          if (failureFromLeftOut(output) || stoppedBySandbox(output)) {
            unchecked.push(check.command);
            results.set(check.command, { at, result: 'not run', unchecked: true });
          } else {
            failed.push(check.command);
            results.set(check.command, { at, result: 'failed' });
          }
        } else {
          passed.push(check.command);
          results.set(check.command, { at, result: 'passed' });
        }
      }
      // Kept apart from `last`: the judge and the final check write that, and a copy's result never counts as the goal's result.
      await this.change((_record, own) => {
        for (const check of own.checks) check.inCopy = results.get(check.command) ?? check.inCopy;
      });
      return { ran: true, failed, passed, notRun, unchecked };
    } finally {
      copiesInUse.delete(dest);
      await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Whether the person asks for the project's tests to pass. Asked once per goal and kept on the mission record. No answer is no, and
   * an answer that could not be asked is not kept, so a later check asks again.
   */
  private async passingTests(signal?: AbortSignal): Promise<{ asks: boolean; quote: string | null }> {
    if (this.passing) return this.passing;
    const stored = (await this.own())?.own.askedTests;
    if (stored) return (this.passing = stored);
    if (!this.session) return { asks: false, quote: null };
    const answer = await askedForPassingTests(this.session, { request: this.words }, signal);
    if (!answer.answered) return { asks: false, quote: null };
    const asks = answer.asks && !(answer.quote && tellsOfPastRun(answer.quote, this.words));
    this.passing = { asks, quote: asks ? answer.quote : null };
    await this.change((_record, own) => void (own.askedTests = this.passing!));
    return this.passing;
  }

  /** Writes down how a round ended. */
  async round(input: { met: boolean; unmet?: number[]; reason: string }): Promise<void> {
    const at = Date.now();
    const ms = at - this.roundBegan;
    this.roundBegan = at;
    await this.change((record, own) => {
      const of = record.checklist?.length ?? 0;
      own.unmet = input.met ? [] : input.unmet ?? own.unmet;
      own.roundCount += 1;
      own.rounds = [...own.rounds, { n: own.roundCount, at, ms, of: own.unmet ? of : 0, shown: of - (own.unmet?.length ?? 0), failed: this.outcome.failed, files: this.ctx.ledger.size, note: input.reason }].slice(-ROUNDS_KEPT);
    });
  }

  /**
   * Things the agent found on the way and has not dealt with: a met goal does not end while one is open. No further look is forced:
   * the person's words are checked by the judge and the independent check, once each (Q3).
   */
  async before(): Promise<string | null> {
    const now = await this.own();
    if (!now) return null;
    const open = now.own.items.filter((item) => item.state === 'open');
    if (open.length) return `Every agreed point is shown, but these things you found are still open:\n${open.map((item) => `- ${item.text}`).join('\n')}\n\nDo each one and call mission with "done", or "drop" it with the reason it is not needed. Then call attempt_completion again.`;
    return null;
  }

  async update(input: { do: 'done_when' | 'check' | 'out_of_scope' | 'found' | 'done' | 'drop'; text: string; why?: string }): Promise<{ ok: boolean; text: string }> {
    await this.readEdits();
    const now = await this.own();
    if (!now) return { ok: false, text: 'This run has no mission to change.' };
    const { own, record } = now;
    const text = input.text.trim();
    const find = (items: MissionItem[]) => items.find((item) => item.state === 'open' && same(item.text, text)) ?? items.find((item) => item.state === 'open' && item.text.toLowerCase().includes(text.toLowerCase()));
    switch (input.do) {
      case 'done_when':
        if (record.checklist?.some((item) => same(item, text))) return { ok: true, text: 'It is already on the list.' };
        await this.change((goal, mission) => {
          goal.checklist = [...(goal.checklist ?? []), text];
          if (mission.unmet) mission.unmet = [...mission.unmet, goal.checklist.length];
        });
        return { ok: true, text: `Added as R${(record.checklist?.length ?? 0) + 1}. The goal is met only when it is shown.` };
      case 'check': {
        if (/[`\n]/.test(text)) return { ok: false, text: 'A check is one line without backticks. Put anything longer in a script in the project and run that.' };
        if (own.checks.some((check) => same(check.command, text))) return { ok: true, text: 'It is already one of the checks.' };
        if (own.checks.length >= MAX_CHECKS) return { ok: false, text: `A mission has at most ${MAX_CHECKS} checks. Put several in one script.` };
        const script = await scriptBehind(this.ctx.root, text);
        await this.change((_goal, mission) => void mission.checks.push({ command: text, by: 'agent', ...(script ? { script } : {}) }));
        await this.freezeChecks();
        this.checkedAt = '';
        return { ok: true, text: 'Added. Codoptic runs it after each round, and the goal is not met while it fails.' };
      }
      case 'out_of_scope':
        await this.change((_goal, mission) => void mission.outOfScope.push(text));
        return { ok: true, text: 'Written down. It does not take anything off "Done when".' };
      case 'found':
        if (own.items.some((item) => item.state === 'open' && same(item.text, text))) return { ok: true, text: 'It is already on the list.' };
        await this.change((_goal, mission) => {
          mission.items.push({ text, state: 'open' });
        });
        return { ok: true, text: 'Added. The goal is not met until it is done, or dropped with a reason.' };
      default: {
        const item = find(own.items);
        if (!item) return { ok: false, text: `Nothing open matches that. Open: ${own.items.filter((entry) => entry.state === 'open').map((entry) => entry.text).join('; ') || 'nothing'}.` };
        if (input.do === 'drop' && !input.why?.trim()) return { ok: false, text: 'Say why it is not needed.' };
        await this.change((_goal, mission) => Object.assign(find(mission.items) ?? {}, input.do === 'drop' ? { state: 'dropped', why: input.why!.trim() } : { state: 'done' }));
        return { ok: true, text: input.do === 'drop' ? 'Dropped, with the reason.' : 'Marked as done.' };
      }
    }
  }

  async text(): Promise<string> {
    await this.readEdits();
    const now = await this.own();
    return now?.own.written ? `${now.own.file ?? 'Kept with the run: this project cannot take the file.'}\n\n${now.own.written}` : 'This run has no mission.';
  }
}
