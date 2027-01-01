/**
 * The run commands of `codoptic`: runs, follow, send, answer, stop, approve and decline. Each one is the page's action on
 * the same route, with the page's own confirmations. Nothing here starts a run; `codoptic exec` does that.
 *
 * Every command takes its I/O and its server client as arguments, so a test can run it with a fake server.
 */
import { needsStopAsk } from '@/components/shared/stopRule';
import { EXIT, normaliseQuestions, readSse, type AskedQuestion } from './exec';
import { followRun, type FollowIO } from './follow';
import { RunCommandError, type BoardApproval, type BoardRun, type RunClient } from './runClient';
import { ago, clip, stripControl, type Style } from './terminalSafe';
import { resolveRun, runLine, runName, runsJson, selectRuns, shortRunId, stateWord } from './runsView';

export const RUN_COMMANDS = ['runs', 'follow', 'send', 'answer', 'stop', 'approve', 'decline'] as const;
export type RunCommandName = (typeof RUN_COMMANDS)[number];

/** Help for each command, with one example. Printed by `codoptic <command> --help`. */
export const RUN_HELP: Record<RunCommandName, string> = {
  runs: `Usage: codoptic runs [--json] [--ids]
What is running, what waits for you, and what finished lately, across every project. One line each, with a short id.

  codoptic runs --json | jq '.[] | select(.state == "waiting")'`,
  follow: `Usage: codoptic follow [run] [--base-url <url>]
Follows a run's words and events until it ends, then prints its outcome. Without a run: the run of this folder.
On a terminal you can type: y or n for a waiting approval, a number or words to answer a question, anything else to send
the run a message. Ctrl-C stops following only; the run keeps going.

  codoptic follow a1b2c3d`,
  send: `Usage: codoptic send <run> "<words>" [--now]   (use - to read the words from standard input)
A running run reads the message after its current step. --now interrupts the step and redirects the run at once.
A finished run's conversation is continued with the message as a new request.

  codoptic send a1b2c3d "Also add a test for the empty case"`,
  answer: `Usage: codoptic answer <run> "<words>" | <number> [<number>...]
Answers the questions a run asked: a number picks an option (one number per question, in order), or words are the answer.

  codoptic answer a1b2c3d 2`,
  stop: `Usage: codoptic stop <run> [--yes]
Stops a run. Edits already made stay. A run that has worked for more than two minutes asks first; --yes skips the question
when there is no terminal to ask in.

  codoptic stop a1b2c3d --yes`,
  approve: `Usage: codoptic approve <run> [<approval-id>] [--yes] [--for-run]
Allows the step a run waits for, once. It prints what will happen and asks y/N first. --for-run allows it for the rest of
the run, after a second question, as the Runs page does. --yes skips the questions, but only together with the approval's
own id, so a script has to name the step it approves.

  codoptic approve a1b2c3d 9f8e7d6 --yes`,
  decline: `Usage: codoptic decline <run> [<approval-id>] [--reason "<words>"]
Declines the step a run waits for. The run is told why and goes on without it.

  codoptic decline a1b2c3d --reason "Use the existing helper instead"`,
};

export interface RunCommandDeps {
  client: RunClient;
  cwd: string;
  now: () => number;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  style: Style;
  /** Standard input and output are both a terminal: questions may be asked and answered. */
  interactive: boolean;
  /** Asks a question at the terminal and returns the answer, or null when there is no one to ask. */
  ask: (question: string) => Promise<string | null>;
  /** The words from standard input, for `send -`. */
  readStdin: () => Promise<string>;
  /** Typed lines while following, when there is a terminal. */
  lines?: AsyncIterable<string>;
  /** Stops following when Ctrl-C is pressed. */
  signal: AbortSignal;
  sleep: (ms: number) => Promise<void>;
  /** Continues a finished conversation with one prompt, as `codoptic exec --session` does. Returns its exit code. */
  continueConversation: (request: { sessionId: string; projectRoot: string; mode: string; prompt: string }) => Promise<number>;
  followIO: (style: Style, interactive: boolean) => FollowIO;
}

interface Parsed {
  positional: string[];
  bool: Set<string>;
  value: Record<string, string>;
}

const COMMON_BOOL = ['--json', '--yes', '--now', '--for-run', '--help', '-h'];
const COMMON_VALUE = ['--reason'];

/** Splits the arguments of one command. Unknown flags are refused, so a typo never does the wrong thing silently. */
export function parseRunArgs(argv: string[], allowed: { bool?: string[]; value?: string[] } = {}): Parsed | RunCommandError {
  const bool = new Set<string>();
  const value: Record<string, string> = {};
  const positional: string[] = [];
  const boolNames = [...COMMON_BOOL, ...(allowed.bool ?? [])];
  const valueNames = [...COMMON_VALUE, ...(allowed.value ?? [])];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '-' || !arg.startsWith('-')) {
      positional.push(arg);
    } else if (boolNames.includes(arg)) {
      bool.add(arg === '-h' ? '--help' : arg);
    } else if (valueNames.includes(arg)) {
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('--') && next.length > 2)) return new RunCommandError(`${arg} needs a value.`, EXIT.usage);
      value[arg] = next;
      i += 1;
    } else {
      return new RunCommandError(`Unknown option ${arg}. Run codoptic <command> --help.`, EXIT.usage);
    }
  }
  return { positional, bool, value };
}

const usage = (message: string): RunCommandError => new RunCommandError(message, EXIT.usage);

/** Looks up one run by the query the person typed, from the board. */
async function findRun(deps: RunCommandDeps, query: string | undefined, command: string): Promise<BoardRun> {
  if (!query) throw usage(`codoptic ${command} needs a run. List them with: codoptic runs`);
  return resolveRun(await deps.client.board(), query);
}

/** A full run id as the runtime makes it. Such a query names one run, so the board is not read for it. */
const FULL_RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;

/**
 * The run an approve or decline acts on. A full run id is read alone (the board grows with every run); a short id or a
 * search is still matched against the board, so the same run is found either way.
 */
async function findApprovalRun(deps: RunCommandDeps, query: string | undefined, command: string): Promise<BoardRun> {
  if (query && FULL_RUN_ID.test(query.trim())) return deps.client.runOnly(query.trim());
  return findRun(deps, query, command);
}

/** y or yes, typed at a prompt. Anything else is no. */
const isYes = (answer: string | null): boolean => /^y(es)?$/i.test((answer ?? '').trim());

export async function runRunsCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv, { bool: ['--ids'] });
  if (parsed instanceof RunCommandError) throw parsed;
  if (parsed.positional.length) throw usage('codoptic runs takes no run id. Use codoptic follow <run> to follow one.');
  const runs = await deps.client.board();
  const shown = selectRuns(runs, deps.now());
  if (parsed.bool.has('--json')) {
    deps.stdout(`${JSON.stringify(runsJson(shown, deps.now()), null, 2)}\n`);
    return EXIT.ok;
  }
  if (parsed.bool.has('--ids')) {
    // For shell completion: the short ids only, one per line.
    if (shown.length) deps.stdout(`${shown.map((run) => shortRunId(run.runId)).join('\n')}\n`);
    return EXIT.ok;
  }
  if (!shown.length) {
    deps.stdout('No runs need you, none are going, and none finished in the last day.\n');
    return EXIT.ok;
  }
  deps.stdout(`${shown.map((run) => runLine(run, deps.style, deps.now())).join('\n')}\n`);
  return EXIT.ok;
}

/** The run `codoptic follow` means when no id is given: this folder's live run, else its latest one. */
export async function pickFolderRun(deps: RunCommandDeps, runs: BoardRun[]): Promise<BoardRun> {
  const here = runs.filter((run) => run.projectRoot === deps.cwd);
  const live = here.filter((run) => run.live || run.approvals.length);
  if (live.length === 1) return live[0]!;
  const pool = live.length ? live : here.slice(0, 1);
  if (!pool.length) throw usage('No run in this folder. List every run with: codoptic runs');
  if (pool.length === 1 || !deps.interactive) {
    if (pool.length > 1) {
      const listed = pool.map((run) => `  ${shortRunId(run.runId)}  ${runName(run)}`).join('\n');
      throw usage(`This folder has ${pool.length} live runs. Name one:\n${listed}`);
    }
    return pool[0]!;
  }
  const listed = pool.map((run, index) => `  ${index + 1}. ${shortRunId(run.runId)}  ${runName(run)}`).join('\n');
  deps.stderr(`${listed}\n`);
  const choice = Number((await deps.ask('Follow which run? (number) ')) ?? '');
  const picked = pool[choice - 1];
  if (!picked) throw usage('No run was chosen.');
  return picked;
}

export async function runFollowCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  if (parsed.positional.length > 1) throw usage('codoptic follow takes one run. Usage: codoptic follow [run]');
  const runs = await deps.client.board();
  const run = parsed.positional[0] ? resolveRun(runs, parsed.positional[0]) : await pickFolderRun(deps, runs);
  const shortId = shortRunId(run.runId);
  deps.stderr(`${deps.style.dim(`Following ${runName(run)} (${shortId}) in ${clip(run.projectName || '', 40)}. Ctrl-C leaves it running.`)}\n`);
  const result = await followRun({
    client: deps.client,
    runId: run.runId,
    io: deps.followIO(deps.style, deps.interactive),
    signal: deps.signal,
    lines: deps.interactive ? deps.lines : undefined,
    sleep: deps.sleep,
  });
  // Standard output for a run that finished or stopped to ask, as exec does; standard error for everything else.
  const write = result.exitCode === EXIT.ok || result.exitCode === EXIT.question ? deps.stdout : deps.stderr;
  write(`${result.message}\n`);
  return result.exitCode;
}

export async function runSendCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  const [query, ...words] = parsed.positional;
  const run = await findRun(deps, query, 'send');
  const text = words.length === 1 && words[0] === '-' ? (await deps.readStdin()).trim() : words.join(' ').trim();
  if (!text) throw usage('codoptic send needs words to send. Usage: codoptic send <run> "<words>"');
  const name = runName(run);
  if (run.live) {
    const now = parsed.bool.has('--now');
    const reply = await deps.client.steer(run.runId, text, now ? 'interrupt' : 'queue');
    const tail = reply.waitingForApproval ? ' It reads this after the approval waiting for you.' : '';
    deps.stdout(`${now ? `Sent now to ${name}: it interrupts the current step.` : `Queued for ${name}: it reads this after its current step.`}${tail}\n`);
    return EXIT.ok;
  }
  if (parsed.bool.has('--now')) deps.stderr('--now only applies to a run that is going. This one has finished, so the words continue its conversation.\n');
  deps.stderr(`${name} has finished. Continuing its conversation with your words.\n`);
  return deps.continueConversation({ sessionId: run.sessionId, projectRoot: run.projectRoot, mode: run.mode || 'code', prompt: text });
}

/** The questions a run asked, read from its event stream. It is read only until the events stop, so a live run is not waited on. */
export async function readAskedQuestions(deps: RunCommandDeps, runId: string, quietMs = 3_000): Promise<AskedQuestion[]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bump = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), quietMs);
  };
  let questions: AskedQuestion[] = [];
  bump();
  try {
    const response = await deps.client.stream(runId, undefined, controller.signal);
    for await (const event of readSse(response.body!)) {
      bump();
      const payload = (event as { payload?: { tool?: unknown; input?: { questions?: unknown } } }).payload;
      if (event.type === 'tool.started' && payload?.tool === 'ask_clarifying_questions') questions = normaliseQuestions(payload.input?.questions);
      if (event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.cancelled') break;
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
  return questions;
}

/** Maps the words to the answer text. Numbers pick an option, one per question, in order; anything else is taken as typed. */
export function answerText(words: string[], questions: AskedQuestion[]): string {
  const numbers = words.every((word) => /^\d+$/.test(word));
  if (!numbers) return words.join(' ').trim();
  return words
    .map((word, index) => {
      const option = questions[index]?.options[Number(word) - 1];
      if (!option) throw usage(`Option ${word} is not one of the choices for question ${index + 1}.`);
      return questions.length > 1 ? `${index + 1}: ${option.label}` : option.label;
    })
    .join('; ');
}

export async function runAnswerCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  const [query, ...words] = parsed.positional;
  const run = await findRun(deps, query, 'answer');
  if (!words.length) throw usage('codoptic answer needs an answer: words, or the option numbers. Usage: codoptic answer <run> "<words>" | <number>');
  const questions = await readAskedQuestions(deps, run.runId);
  if (!questions.length) throw new RunCommandError(`${runName(run)} has not asked a question.`, EXIT.failed);
  const answer = answerText(words, questions);
  if (run.live) {
    const reply = await deps.client.steer(run.runId, answer, 'queue');
    deps.stdout(`Answered ${runName(run)}: ${clip(answer, 160)}${reply.waitingForApproval ? ' (after the approval waiting for you)' : ''}\n`);
    return EXIT.ok;
  }
  return deps.continueConversation({ sessionId: run.sessionId, projectRoot: run.projectRoot, mode: run.mode || 'code', prompt: answer });
}

export async function runStopCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  const run = await findRun(deps, parsed.positional[0], 'stop');
  if (!run.live) {
    deps.stdout(`${runName(run)} is not running (${stateWord(run).word.toLowerCase()}).\n`);
    return EXIT.ok;
  }
  if (needsStopAsk(run.startedAt, deps.now())) {
    const worked = ago(run.startedAt, deps.now()).replace(' ago', '').replace('just now', 'a moment');
    if (!parsed.bool.has('--yes')) {
      if (!deps.interactive) throw usage(`${runName(run)} has worked for ${worked}. Stopping it needs --yes here, because nobody can be asked.`);
      const answer = await deps.ask(`${runName(run)} has worked for ${worked}. Edits already made stay. Stop the run? [y/N] `);
      if (!isYes(answer)) {
        deps.stdout('The run keeps going.\n');
        return EXIT.ok;
      }
    }
  }
  const stopped = await deps.client.cancel(run.runId);
  deps.stdout(stopped ? `Stopped ${runName(run)}. Edits already made stay.\n` : `${runName(run)} was already ending.\n`);
  return EXIT.ok;
}

/** The approval the person means: the named one, or the only one waiting. */
export function chooseApproval(run: BoardRun, id: string | undefined, verb: string): BoardApproval {
  if (!run.approvals.length) throw new RunCommandError(`Nothing is waiting for you in ${runName(run)}.`, EXIT.failed);
  if (id) {
    const match = run.approvals.find((approval) => approval.id === id || approval.id.startsWith(id));
    if (!match) throw new RunCommandError(`No approval ${clip(id, 40)} is waiting in ${runName(run)}. Waiting: ${run.approvals.map((item) => item.id).join(', ')}`, EXIT.failed);
    return match;
  }
  if (run.approvals.length === 1) return run.approvals[0]!;
  const listed = run.approvals.map((item) => `  ${item.id}  ${stripControl(item.tool)}`).join('\n');
  throw usage(`${runName(run)} has ${run.approvals.length} steps waiting. Name the one to ${verb}:\n${listed}`);
}

/** What approving will do, in the page's words, so the person reads it before answering. */
export function describeApproval(run: BoardRun, approval: BoardApproval, forRun: boolean): string {
  const what = approval.tool === 'run_command' ? 'run a command' : `use ${approval.tool.replace(/_/g, ' ')}`;
  const input = clip(approval.input, 300);
  const lines = [`${runName(run)} wants to ${what}:`, input ? `  ${input}` : ''];
  if (forRun && approval.forRun === 'site') lines.push('For this run: it clicks and types on this site without asking until the run ends. Sending, buying, deleting and posting still ask.');
  else if (forRun) lines.push('For this run: this exact action runs without asking until the run ends.');
  else lines.push('Once: this one step runs, then the run goes on.');
  return lines.filter(Boolean).join('\n');
}

export async function runApproveCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  const [query, id] = parsed.positional;
  const yes = parsed.bool.has('--yes');
  const forRun = parsed.bool.has('--for-run');
  if (yes && !id) throw usage(`--yes needs the approval's id, so a script names the step it approves. Usage: codoptic approve <run> <approval-id> --yes`);
  const run = await findApprovalRun(deps, query, 'approve');
  const approval = chooseApproval(run, id, 'approve');
  if (approval.atMac) throw usage('This has to be set up on your Mac in Code. From here you can only decline it: codoptic decline <run> <approval-id>');
  if (approval.inCodoptic) throw usage('This is answered in Codoptic, not from here. From here you can only decline it: codoptic decline <run> <approval-id>');
  if (forRun && approval.forRun === 'no') throw usage('This step cannot be allowed for the whole run. Approve it once instead.');
  const description = describeApproval(run, approval, forRun);
  if (!yes) {
    if (!deps.interactive) throw usage(`Approving needs a terminal to confirm. To approve from a script, name the step: codoptic approve ${shortRunId(run.runId)} ${approval.id} --yes`);
    // Said before the question: a y/N that the switch would then refuse is a question the person should never be asked.
    deps.client.assertApprovalSwitchOn();
    deps.stdout(`${description}\n`);
    if (!isYes(await deps.ask('Approve? [y/N] '))) {
      deps.stdout('Not approved. The step stays waiting.\n');
      return EXIT.ok;
    }
    if (forRun && !isYes(await deps.ask('Allow it for the rest of this run? [y/N] '))) {
      deps.stdout('Not approved for the run. Nothing was allowed.\n');
      return EXIT.ok;
    }
  }
  await deps.client.decide(approval.id, { approve: true, scope: forRun ? 'session' : 'once' });
  deps.stdout(`Approved: ${stripControl(approval.tool).replace(/_/g, ' ')}${forRun ? ' for this run' : ''}. The run goes on.\n`);
  return EXIT.ok;
}

export async function runDeclineCommand(argv: string[], deps: RunCommandDeps): Promise<number> {
  const parsed = parseRunArgs(argv);
  if (parsed instanceof RunCommandError) throw parsed;
  const [query, id] = parsed.positional;
  const run = await findApprovalRun(deps, query, 'decline');
  const approval = chooseApproval(run, id, 'decline');
  const reason = parsed.value['--reason']?.trim() || 'The person declined this step from the terminal. Find another way, or say in your final reply what was not done.';
  await deps.client.decide(approval.id, { approve: false, reason });
  deps.stdout(`Declined: ${stripControl(approval.tool).replace(/_/g, ' ')}. The run goes on without it.\n`);
  return EXIT.ok;
}

/** Routes one run command. Help prints the command's help and exits 0. */
export async function runRunCommand(name: RunCommandName, argv: string[], deps: RunCommandDeps): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    deps.stdout(`${RUN_HELP[name]}\n`);
    return EXIT.ok;
  }
  switch (name) {
    case 'runs':
      return runRunsCommand(argv, deps);
    case 'follow':
      return runFollowCommand(argv, deps);
    case 'send':
      return runSendCommand(argv, deps);
    case 'answer':
      return runAnswerCommand(argv, deps);
    case 'stop':
      return runStopCommand(argv, deps);
    case 'approve':
      return runApproveCommand(argv, deps);
    case 'decline':
      return runDeclineCommand(argv, deps);
  }
}

