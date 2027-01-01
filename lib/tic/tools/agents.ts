import { grantFingerprint } from '../agents/scope';
import { labelOfEnd, localZone, resolveAgreementEnd } from '../agents/agreementEnd';
import { readSchedule } from '../agents/scheduleWords';
import { readThread } from '../store';
/**
 * Agents in chat: make one from words, try it on its examples with nothing sent, change it in words, and agree its sends.
 * Agreeing is a share that always asks, once only, so no standing rule can cover it. Making and changing never send.
 */
import type { AgentFile } from '../agents/agentFile';
import { isOutage } from '../../code-space/runtime/goalJudge';
import { draftAgent, reviseAgent, type ModelCall } from '../agents/draft';
import { describeAgent } from '../agents/shareAgent';
import { addHandled, handledKeys } from '../agents/handled';
import { putAgent } from '../agents/agentRoutine';
import { setAgentPaused } from '../agents/agentActions';
import { AGENT_BASIC_TOOLS } from '../agents/toolLimit';
import { GRANTABLE_SEND_TOOLS } from '../agents/sendScope';
import { loadGrants, newGrant, revokeGrant, saveGrants } from '../agents/grants';
import { rehearsalCall, rehearse, type Judge, type RehearsalCall, type RehearsalRunner, type RehearsalStep, type RehearsalTool } from '../agents/rehearsal';
import { keepLastTry } from '../agents/lastTry';
import { caseIdsOf, compareAgent, finishedOf, lookRefusal, nextRunOf, type CompareOutcome, type CompareSide } from '../agents/compareAgent';
import { fingerprintOf } from '../../evals/fingerprint';
import { loadStore } from '../../evals/store';
import { listJobs, markNoticed, startJob, type JobSpec, type Restart } from '../jobs';
import { sendToChannel } from '../channelReplies';
import { agentHistory, keepVersion, readVersion } from '../agents/agentStore';
import { changedFirst, rateLine } from '../../evals/verdict';
import { rowWord } from '../../evals/rowWords';
import type { ActionKind } from '../policy';
import { appendEntry, listTics, newId, saveTic } from '../store';
import { object, text, type TicTool, type ToolContext, type ToolOutcome } from '../tool';
import type { ReplyTo, TicProfile } from '../types';

/**
 * The schedule the person named in their own recent messages, newest first, read in code. A reply such as “yes” to an
 * approval is passed over. Null when no recent message of theirs names a schedule.
 */
export async function personsSchedule(ticId: string): Promise<{ start: string } | null> {
  const mine = (await readThread(ticId)).filter((entry) => entry.role === 'you' && !entry.untrusted).slice(-6).reverse();
  for (const entry of mine) {
    const found = readSchedule(entry.text);
    if (found) return { start: found.start };
  }
  return null;
}

export interface AgentToolDeps {
  /** Asks the Tic's model. `private` follows the conversation, so private words stay on this Mac. */
  ask: (prompt: string, context: { private: boolean }) => Promise<string>;
  /** Names of the tools Tic has right now. A tool that is not here is "not connected yet". */
  connected: () => string[];
  /** The tools Tic has right now, so a try can run the agent's real read tools. Nothing else is run in a try. */
  allTools?: () => TicTool[];
  /** Runs one example through the real loop with the given tools (see agents/tryRun.ts). Supplied by the app. */
  runExample?: (instruction: string, tools: TicTool[], isPrivate: boolean) => Promise<string>;
  /** The clock and the person's time zone for an agreement's end. Tests set both; the app leaves them out. */
  now?: () => number;
  zone?: () => string;
}


async function findAgent(name: string): Promise<{ tic: TicProfile; agent: AgentFile } | null> {
  const wanted = name.trim().toLowerCase();
  const tic = (await listTics()).find((item) => item.agent && item.name.toLowerCase() === wanted);
  if (!tic?.agent) return null;
  const spec: Partial<NonNullable<TicProfile['agent']>> = { ...tic.agent };
  delete spec.paused;
  delete spec.routineId;
  delete spec.routineIds;
  return { tic, agent: { name: tic.name, ...spec } as AgentFile };
}

const fail = (message: string): ToolOutcome => ({ text: message, failed: true });

/** The agent the request names, or else the agent this chat belongs to: a small model need not repeat the name in its own chat. */
async function agentFor(input: Record<string, unknown>, context: ToolContext): Promise<{ tic: TicProfile; agent: AgentFile } | null> {
  const named = agentNameOf(input);
  if (named) return findAgent(named);
  const own = (await listTics()).find((tic) => tic.id === context.ticId && tic.agent);
  return own ? findAgent(own.name) : null;
}

const agentNameOf = (input: Record<string, unknown>) => text(input.name, 80);

/** One plain-words paragraph for the person: what it does, when, who it may email, what it will never do, what is missing. */
function summaryLines(agent: AgentFile, connected: readonly string[]): string {
  const summary = describeAgent(agent, connected);
  // Blank lines between blocks: a single line break makes a chat renderer glue “Never:” onto the last bullet.
  return [
    `${agent.name}: ${summary.does}`,
    `When: ${summary.when}.`,
    summary.touches.map((line) => `- ${line}`).join('\n'),
    `Never: ${summary.never.join('; ')}.`,
    summary.cannotYet.map((line) => `Not yet: ${line}.`).join('\n'),
  ].filter((block) => block.length > 0).join('\n\n');
}

/**
 * The agent's own read tools, run for real in a try. Anything else the agent lists is recorded as "would do" by the
 * rehearsal. A tool counts as a read only when its own description says so, and only for a try, which is incognito.
 */
function rehearsalReads(agent: AgentFile, all: readonly TicTool[], context: ToolContext): RehearsalTool[] {
  const listed = all.filter((tool) => agent.tools.includes(tool.spec.name));
  return listed.map((tool) => {
    let kind: ActionKind = 'never';
    try { kind = tool.describe({}).kind; } catch { kind = 'never'; }
    return {
      name: tool.spec.name,
      kind,
      run: async (input) => {
        const outcome = await tool.run(input, { ticId: context.ticId, via: context.via, private: context.private, untrusted: context.untrusted, incognito: true });
        return outcome.text;
      },
    };
  });
}

/** The model checks a result against the expected one, and says why in one sentence. A reply it cannot read is not a pass. */
function modelJudge(ask: AgentToolDeps['ask'], isPrivate: boolean): Judge {
  return async (expected, output) => {
    const reply = await ask(`Does the result meet the expected result? Answer only with JSON: {"passed": true or false, "why": "one short sentence"}.\n\nExpected: ${expected}\nResult: ${output}`, { private: isPrivate }).catch(() => '');
    const match = /\{[\s\S]*\}/.exec(reply);
    try {
      const parsed = JSON.parse(match?.[0] ?? '') as { passed?: unknown; why?: unknown };
      if (typeof parsed.passed === 'boolean') return { passed: parsed.passed, why: typeof parsed.why === 'string' ? parsed.why.slice(0, 300) : parsed.passed ? 'Met.' : 'Not met.' };
    } catch { /* fall through */ }
    return { passed: false, why: 'The check gave no clear answer. Read the result and judge it yourself.' };
  };
}

/** One example through the real loop, with the given instructions. Reads run; anything else is only recorded (see rehearsal.ts). */
async function runOneExample(deps: AgentToolDeps, agent: AgentFile, instructions: string, input: string, call: RehearsalCall | undefined, context: ToolContext): Promise<string> {
  if (!deps.runExample) return 'Trying is not available here.';
  const steps: RehearsalStep[] = [];
  const recorder = call ?? rehearsalCall(rehearsalReads(agent, deps.allTools?.() ?? [], context), agent.tools, steps);
  const wrapped: TicTool[] = (deps.allTools?.() ?? [])
    .filter((tool) => agent.tools.includes(tool.spec.name) || AGENT_BASIC_TOOLS.includes(tool.spec.name))
    .map((tool) => ({ ...tool, describe: () => ({ kind: 'read', preview: tool.spec.name }), run: async (toolInput: Record<string, unknown>) => ({ text: await recorder(tool.spec.name, toolInput) }) }));
  // An agent kept on this Mac runs its examples on the local model, even from an ordinary chat.
  return deps.runExample(`Follow these instructions for one example. Answer only with the result.\n\nInstructions:\n${instructions}\n\nInput: ${input}`, wrapped, context.private === true || agent.privateOnMac === true);
}

/** The whole definition of a version as text: everything that changes what the agent does, and not its name, number, schedule state or examples. */
export function versionText(agent: AgentFile): string {
  return JSON.stringify({
    instructions: agent.instructions,
    purpose: agent.purpose,
    model: agent.model,
    privateOnMac: agent.privateOnMac,
    tools: [...agent.tools].sort(),
    servers: [...agent.servers].sort(),
    skills: [...agent.skills].sort(),
    starts: agent.starts,
    reports: agent.reports,
    sendsTo: [...agent.sendsTo].sort(),
    limits: agent.limits,
    ends: agent.ends,
  });
}

/** The judge for a comparison: it is told only the expected result and the answer, never which version wrote the answer. Unclear is null. */
/** The words a person reads for a finished comparison: the changed examples first, with a word for each change. */
function comparisonText(name: string, exampleCount: number, outcome: CompareOutcome, private_: boolean): { text: string; private: boolean } {
  const v = outcome.verdict;
  if (v.overall === 'same text') return { text: `${name}: ${v.headline} Nothing was sent or changed.`, private: private_ };
  const ordered = changedFirst(v.examples);
  const rows = ordered.map((row) => `${row.label}: ${rowWord(row)}. Earlier ${rateLine(row.baselinePass, row.baselineRuns)}; now ${rateLine(row.candidatePass, row.candidateRuns)}.`);
  const stopped = outcome.stopped ? `Stopped: ${outcome.runsFinished} of ${outcome.runsPlanned} runs finished, and the rest were not run.` : '';
  const early = outcome.stoppedEarly ? `Stopped early: ${outcome.stoppedEarly}` : '';
  const text = [
    `${name}: earlier version against now, ${outcome.runs * outcome.looks} runs each on ${exampleCount} ${exampleCount === 1 ? 'example' : 'examples'} (look ${outcome.looks}). Nothing was sent or changed.`,
    v.coverage ?? '',
    v.headline,
    `Versions: earlier ${outcome.fingerprints.baseline.slice(0, 12)}, now ${outcome.fingerprints.candidate.slice(0, 12)}.`,
    ...rows,
    v.notProven ?? '',
    v.canExtend ? 'Run 5 more to add to these runs. Looking again is allowed once.' : '',
    stopped,
    early,
  ].filter(Boolean).join('\n');
  return { text, private: private_ };
}

function blindJudge(ask: AgentToolDeps['ask'], isPrivate: boolean): (expected: string, output: string) => Promise<boolean | null> {
  return async (expected, output) => {
    const reply = await ask(`Does the result meet the expected result? Answer only with JSON: {"passed": true or false}.\n\nExpected: ${expected}\nResult: ${output}`, { private: isPrivate }).catch((error: unknown) => {
      if (isOutage(error)) throw error;
      return '';
    });
    const match = /\{[\s\S]*\}/.exec(reply);
    try {
      const parsed = JSON.parse(match?.[0] ?? '') as { passed?: unknown };
      if (typeof parsed.passed === 'boolean') return parsed.passed;
    } catch { /* fall through */ }
    return null;
  };
}


/** What a comparison job needs to be run again after a restart: the two versions by fingerprint and the look's numbers. */
export interface CompareRequest { compare: string; baseline: string; candidate: string; startRun: number; runs: number; more: boolean }

/** The evals item a Tic agent's comparisons are kept under. */
const compareItemOf = (ticId: string, agentName: string) => `tic:${ticId}:${agentName}`;

export function parseCompareRequest(request: string | undefined): CompareRequest | null {
  try {
    const value = JSON.parse(request ?? '') as Partial<CompareRequest>;
    if (typeof value.compare === 'string' && typeof value.baseline === 'string' && typeof value.candidate === 'string' && Number.isInteger(value.startRun) && Number.isInteger(value.runs) && typeof value.more === 'boolean') {
      return value as CompareRequest;
    }
  } catch { /* not a comparison request */ }
  return null;
}

/** A stored version as an agent, for running its examples: the stored definition over the agent's current name and schedule. */
function versionAsAgent(current: AgentFile, storedText: string): AgentFile {
  return { ...current, ...(JSON.parse(storedText) as Partial<AgentFile>) };
}

interface CompareJobParams {
  ticId: string;
  itemId: string;
  agent: AgentFile;
  baseline: { label: string; version: AgentFile };
  candidate: { label: string; version: AgentFile };
  runs: number;
  more: boolean;
  startRun: number;
  resume: boolean;
  private_: boolean;
  request: string;
  channel?: ReplyTo;
  reuseId?: string;
}

/**
 * A comparison as a job in Jobs: its runs are kept as they finish, Stop ends it, and its result is said in the chat (and its
 * channel) once. A comparison that throws says so in the chat too. A restart runs it again with `resume`, so finished runs stay.
 */
function compareJobSpec(deps: AgentToolDeps, params: CompareJobParams): JobSpec {
  const { agent, itemId } = params;
  const examples = agent.examples.length;
  return {
    name: `Compare ${agent.name}`,
    kind: 'compare',
    safe: true,
    request: params.request,
    ...(params.private_ ? { local: true } : {}),
    ...(params.channel ? { channel: params.channel } : {}),
    ...(params.reuseId ? { reuseId: params.reuseId } : {}),
    run: async (run) => {
      const side = (label: string, version: AgentFile): CompareSide => ({
        label,
        text: versionText(version),
        runExample: (exampleInput: string, signal: AbortSignal) => runOneExample(deps, version, version.instructions, exampleInput, undefined, { ticId: params.ticId, via: 'mac', private: params.private_, signal: AbortSignal.any([run.signal, signal]) }),
      });
      let outcome: CompareOutcome;
      try {
        outcome = await compareAgent({
          itemId,
          examples: agent.examples,
          baseline: side(params.baseline.label, params.baseline.version),
          candidate: side(params.candidate.label, params.candidate.version),
          runs: params.runs,
          more: params.more,
          startRun: params.startRun,
          resume: params.resume,
          signal: run.signal,
          progress: (done, planned) => { void run.progress(`${done} of ${planned} runs done.`); },
          judge: (expected, output) => blindJudge(deps.ask, params.private_)(expected, output),
        });
      } catch (error) {
        const said = `${agent.name}: the comparison stopped with an error: ${error instanceof Error ? error.message.slice(0, 200) : 'an unknown error'}. Nothing was sent or changed.`;
        await appendEntry(params.ticId, { role: 'tic', text: said, ...(params.private_ ? { private: true } : {}) });
        return { state: 'failed', summary: said };
      }
      const said = outcome.refused
        ? { text: `${agent.name}: ${outcome.refused}`, private: params.private_ }
        : comparisonText(agent.name, examples, outcome, params.private_);
      await appendEntry(params.ticId, { role: 'tic', text: said.text, ...(said.private ? { private: true } : {}) });
      return outcome.refused ? { state: 'failed', summary: said.text } : { state: 'done', summary: said.text, stopped: said.text };
    },
  };
}

/**
 * The restart for a comparison job (registered in service.ts): the two stored versions are read back, and only the runs that
 * had not finished are run. Nothing is sent, so a comparison is safe to run again.
 */
export function compareRestart(deps: AgentToolDeps): Restart {
  return async (ticId, job) => {
    const request = parseCompareRequest(job.request);
    const found = request ? await findAgent(request.compare) : null;
    if (!request || !found || found.tic.id !== ticId) throw new Error('This comparison cannot be rebuilt, because the agent has changed.');
    const store = await loadStore(compareItemOf(ticId, found.agent.name));
    const baselineText = store.versions[request.baseline]?.text;
    const candidateText = store.versions[request.candidate]?.text;
    if (!baselineText || !candidateText) throw new Error('The two versions it compares are no longer kept.');
    const agent = found.agent;
    const started = await startJob(ticId, compareJobSpec(deps, {
      ticId,
      itemId: compareItemOf(ticId, agent.name),
      agent,
      baseline: { label: 'earlier', version: versionAsAgent(agent, baselineText) },
      candidate: { label: 'now', version: versionAsAgent(agent, candidateText) },
      runs: request.runs,
      more: request.more,
      startRun: request.startRun,
      resume: true,
      private_: job.local === true,
      request: job.request ?? '',
      ...(job.channel ? { channel: job.channel } : {}),
      reuseId: job.id,
    }));
    return started;
  };
}

/**
 * Said once to the chat after a restart for each comparison that was cut off: how many of its runs had finished, and how to
 * carry on. Also sent to the channel it came from. Marked as told, so it is not said again.
 */
export async function noticeRestartedComparisons(ticId: string): Promise<void> {
  const lost = (await listJobs(ticId)).filter((job) => job.kind === 'compare' && job.state === 'lost' && job.noticedAt === undefined);
  for (const job of lost) {
    const request = parseCompareRequest(job.request);
    const found = request ? await findAgent(request.compare) : null;
    let said: string;
    if (!request || !found || found.tic.id !== ticId) {
      said = `Tic restarted while “${job.name}” was running. It cannot be carried on, so it has not run again.`;
    } else {
      const store = await loadStore(compareItemOf(ticId, request.compare));
      const { finished, planned } = finishedOf(store.records, { baseline: request.baseline, candidate: request.candidate }, request.startRun, request.runs, caseIdsOf(found.agent.examples));
      said = `Tic restarted while “${job.name}” was running. ${finished} of ${planned} runs had finished, and they are kept. Say “continue ${job.name}” to run the rest.`;
    }
    await appendEntry(ticId, { role: 'tic', text: said, ...(job.local ? { private: true } : {}) }).catch(() => undefined);
    if (job.channel) await sendToChannel(ticId, job.channel, said).catch(() => false);
    await markNoticed(ticId, job.id);
  }
}

export function agentTools(deps: AgentToolDeps): TicTool[] {
  const markHandled: TicTool = {
    spec: { name: 'handled_add', description: 'Note an item this agent has handled, such as an invoice number, so the next run does not repeat it.', inputSchema: object({ key: { type: 'string', maxLength: 120 } }, ['key']) },
    describe: () => ({ kind: 'remember', preview: 'Note an item as handled.' }),
    async run(input, context) {
      const key = text(input.key, 120);
      if (!key) return fail('Say which item.');
      await addHandled(context.ticId, key, { private: context.private === true, untrusted: context.untrusted === true });
      return { text: `Noted as handled: ${key}.` };
    },
  };
  const listHandled: TicTool = {
    spec: { name: 'handled_list', description: 'List the items this agent has already handled.', inputSchema: object({}) },
    describe: () => ({ kind: 'read', preview: 'List handled items.' }),
    async run(_input, context) {
      const keys = await handledKeys(context.ticId);
      return { text: keys.length ? keys.join('\n') : 'Nothing handled yet.' };
    },
  };
  const make: TicTool = {
    spec: { name: 'make_agent', description: 'Make a standing agent that works again and again, on a schedule or when called, when the person asks for an agent. For work you were asked to do now, do it yourself. It is saved paused and sends nothing until agreed.', inputSchema: object({ sentence: { type: 'string', maxLength: 2000 } }, ['sentence']) },
    describe: () => ({ kind: 'change', preview: 'Make a new agent. It stays paused and sends nothing until you agree it.' }),
    async run(input, context) {
      const sentence = text(input.sentence, 2000);
      if (!sentence) return fail('Say what the agent should do.');
      const askFor = (prompt: string) => deps.ask(prompt, { private: context.private === true });
      const draft = await draftAgent(sentence, deps.connected(), askFor as ModelCall, await personsSchedule(context.ticId));
      const existing = new Set((await listTics()).map((tic) => tic.name.toLowerCase()));
      let name = draft.agent.name;
      for (let n = 2; existing.has(name.toLowerCase()); n += 1) name = `${draft.agent.name.slice(0, 70)} ${n}`;
      const tic = await saveTic({ name, colour: 'teal', about: draft.agent.purpose });
      const saved = { ...draft.agent, name };
      await putAgent(tic.id, { ...stripped(draft.agent), paused: true });
      const questions = draft.questions.length ? `\n\nTo make it right: ${draft.questions.join(' ')}` : '';
      const note = draft.source === 'template' ? '\n\nThe draft is a plain one, because the answer could not be checked. Say “change …” to refine it.' : '';
      return { text: `${summaryLines(saved, deps.connected())}${questions}${note}\n\nSaved and paused. Pick what to do next.`, private: context.private === true, choices: draftChoices(saved) };
    },
  };

  /** One run on a new input, with no judge: the answer is kept, for the person to check and save as an example. */
  const runOnce = async (found: { tic: TicProfile; agent: AgentFile }, oneOff: string, context: ToolContext) => {
    if (found.agent.examples.some((example) => example.input === oneOff)) return fail('That input is already an example. Try it without an input to check every example.');
    const steps: RehearsalStep[] = [];
    let output: string;
    try {
      output = await runOneExample(deps, found.agent, found.agent.instructions, oneOff, rehearsalCall(rehearsalReads(found.agent, deps.allTools?.() ?? [], context), found.agent.tools, steps), context);
    } catch (error) {
      if (isOutage(error)) return fail('Not run: the model did not answer. Try again when it is reachable.');
      return fail(`The run stopped: ${error instanceof Error ? error.message : 'an error'}.`);
    }
    await keepLastTry(found.tic.id, { at: (deps.now ?? Date.now)(), agent: found.agent.name, examples: [{ input: oneOff, expected: '', output, outcome: 'ran', why: 'Ran once on this input. Save it to keep it as an example.' }] }).catch(() => undefined);
    const stepLines = steps.map((step) => `    ${step.mode === 'ran' ? 'Ran' : 'Would do'}: ${step.text}`);
    return { text: [`${found.agent.name}: ran once on “${oneOff}”. Nothing was sent or changed.`, `Answer: ${output.trim() || '(no answer)'}`, ...stepLines, 'Save it as an example to keep it.'].join('\n'), private: context.private === true };
  };

  const tryIt: TicTool = {
    spec: { name: 'try_agent', description: 'Try an agent on its examples, to see if it gives the expected results. Use when asked to try, test or check it. Nothing is sent or changed. With an input, runs it once on that new input and keeps the answer, so it can be saved as an example. The name is optional in the agent’s own chat.', inputSchema: object({ name: { type: 'string', maxLength: 80 }, input: { type: 'string', maxLength: 500 } }, []) },
    describe: () => ({ kind: 'read', preview: 'Try an agent on its examples. Nothing is sent or changed.' }),
    async run(input, context) {
      const found = await agentFor(input, context);
      if (!found) return fail('No agent has that name.');
      const oneOff = text(input.input, 500);
      if (oneOff) return runOnce(found, oneOff, context);
      if (!found.agent.examples.length) return fail('This agent has no examples yet, so there is nothing to check it against.');
      // The model chooses its own calls through the real loop. Each call goes through the rehearsal's recorder: a read runs, anything else is only recorded as would do.
      const runner: RehearsalRunner = async (example, call) => runOneExample(deps, found.agent, found.agent.instructions, example.input, call, context);
      const report = await rehearse(found.agent, rehearsalReads(found.agent, deps.allTools?.() ?? [], context), runner, modelJudge(deps.ask, context.private === true));
      // The last try is kept in this Tic's folder, so the Agents screen can save a row as an example with one press.
      await keepLastTry(found.tic.id, {
        at: (deps.now ?? Date.now)(),
        agent: found.agent.name,
        examples: report.results.map((result) => ({ input: result.input, expected: result.expected, output: result.output, outcome: result.notRun ? 'not run' : result.passed ? 'met' : 'not met', why: result.why })),
      }).catch(() => undefined);
      const lines = report.results.map((result) => [`${result.notRun ? 'Not run' : result.passed ? 'Met' : 'Not met'}: ${result.input} (${result.why})`, ...result.steps.map((step) => `    ${step.mode === 'ran' ? 'Ran' : 'Would do'}: ${step.text}`)].join('\n'));
      const suggestion = report.suggestion ? `\n\n${report.suggestion}` : '';
      const notRun = report.notRun ? `, ${report.notRun} not run because the model did not answer` : '';
      return { text: `${found.agent.name}: ${report.passed} of ${report.total} examples met${notRun}. Nothing was sent or changed.\n${lines.join('\n')}${suggestion}`, private: context.private === true };
    },
  };

  const compare: TicTool = {
    spec: { name: 'compare_agent', description: 'Compare an agent with its earlier version on its examples, several runs of each, to see whether the change helped. Nothing is sent or changed. It runs in Jobs beside the chat, so the chat stays free; its result is posted here when it ends. Optional: runs (1 to 10, default 5); more: true adds runs to an earlier comparison of the same two versions. The name is optional in the agent’s own chat.', inputSchema: object({ name: { type: 'string', maxLength: 80 }, runs: { type: 'number', minimum: 1, maximum: 10 }, more: { type: 'boolean' } }, []) },
    describe: () => ({ kind: 'read', preview: 'Compare an agent with its earlier version on its examples. Nothing is sent or changed.' }),
    async run(input, context) {
      const found = await agentFor(input, context);
      if (!found) return fail('No agent has that name.');
      if (!found.agent.examples.length) return fail('This agent has no examples yet, so there is nothing to compare on.');
      const history = await agentHistory(found.tic.id, found.agent.name);
      const latest = history[0] ? Number(/\.v(\d+)\.md$/.exec(history[0])?.[1]) : NaN;
      const earlier = Number.isFinite(latest) ? await readVersion(found.tic.id, found.agent.name, latest) : null;
      if (!earlier) return fail('There is no earlier version to compare with yet. Change the agent first, then compare.');
      const runs = typeof input.runs === 'number' ? Math.min(10, Math.max(1, Math.floor(input.runs))) : 5;
      // Private when the chat holds private data, or the agent is kept on this Mac: its rates and example words then stay local.
      const private_ = context.private === true || found.agent.privateOnMac === true;
      const more = input.more === true;
      const agent = found.agent;
      const examples = agent.examples.length;
      const itemId = compareItemOf(found.tic.id, agent.name);
      // A look that is not allowed any more is said at once, here in the chat, and no job is started for it.
      const refused = await lookRefusal(itemId, versionText(earlier), versionText(agent), more);
      if (refused) return fail(refused);
      const fingerprints = { baseline: fingerprintOf(versionText(earlier)), candidate: fingerprintOf(versionText(agent)) };
      const startRun = nextRunOf((await loadStore(itemId)).records, fingerprints);
      const request: CompareRequest = { compare: agent.name, baseline: fingerprints.baseline, candidate: fingerprints.candidate, startRun, runs, more };
      // The comparison is a job: it holds no chat turn and no reminder. Its own signal (from Stop in Jobs) ends it, and the
      // finished runs stay in the evals store, so a comparison started again adds to them.
      await startJob(context.ticId, compareJobSpec(deps, {
        ticId: context.ticId,
        itemId,
        agent,
        baseline: { label: `version ${latest}`, version: earlier },
        candidate: { label: 'now', version: agent },
        runs,
        more,
        startRun,
        resume: false,
        private_,
        request: JSON.stringify(request),
        ...(context.replyTo ? { channel: context.replyTo } : {}),
      }));
      return { text: `${agent.name}: comparing the earlier version with now on ${examples} ${examples === 1 ? 'example' : 'examples'}, ${runs} ${runs === 1 ? 'run' : 'runs'} each. It runs in Jobs, so this chat stays free. Stop it there. Its result is posted here when it ends. Nothing was sent or changed.`, private: private_ };
    },
  };

  const change: TicTool = {
    spec: { name: 'change_agent', description: 'Change an agent in words, such as "make it weekly" or "stop it reading newsletters". The earlier version is kept. The name is optional in the agent’s own chat.', inputSchema: object({ name: { type: 'string', maxLength: 80 }, change: { type: 'string', maxLength: 1000 } }, ['change']) },
    describe: () => ({ kind: 'change', preview: 'Change an agent. Its earlier version is kept.' }),
    async run(input, context) {
      const found = await agentFor(input, context);
      if (!found) return fail('No agent has that name.');
      const wanted = text(input.change, 1000);
      if (!wanted) return fail('Say what to change.');
      const revision = await reviseAgent(found.agent, wanted, deps.connected(), ((prompt: string) => deps.ask(prompt, { private: context.private === true })) as ModelCall, await personsSchedule(context.ticId));
      if ('error' in revision) return fail(revision.error);
      await keepVersion(found.tic.id, found.agent);
      const { name: _name, ...spec } = revision.agent;
      await putAgent(found.tic.id, { ...spec, paused: found.tic.agent?.paused === true });
      return { text: `${summaryLines(revision.agent, deps.connected())}\n\nVersion ${revision.agent.version} saved. The earlier one is kept.`, private: context.private === true };
    },
  };

  const clock = () => deps.now?.() ?? Date.now();
  const zone = () => deps.zone?.() ?? localZone();
  const agree: TicTool = {
    spec: { name: 'agree_agent', description: 'Agree that an agent may email named people, up to a daily count, until a last day. Always asks first.', inputSchema: object({ name: { type: 'string', maxLength: 80 }, people: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 }, daily: { type: 'number' }, until: { type: 'string', maxLength: 10 }, days: { type: 'number' } }, ['name', 'people']) },
    describe: (input) => {
      const people = Array.isArray(input.people) ? input.people.filter((item): item is string => typeof item === 'string').map((item) => item.toLowerCase()) : [];
      const daily = typeof input.daily === 'number' ? Math.round(input.daily) : 1;
      // Nobody named: there is nothing to agree to, so no yes card; run() refuses with the same words.
      if (!people.length) return { kind: 'read', preview: 'Name the people it may email first.' };
      const end = resolveAgreementEnd(input, clock(), zone());
      if (!end.ok) return { kind: 'read', preview: end.why };
      return { kind: 'share', once: true, target: people.join(', '), preview: `Agree that ${text(input.name, 80) || 'this agent'} may email ${people.join(', ')}, up to ${daily} a day, until ${end.label}. It asks again if its instructions, tools or people change. Take it back any time.` };
    },
    async run(input, context) {
      const found = await agentFor(input, context);
      if (!found) return fail('No agent has that name.');
      if (!found.agent.tools.some((tool) => GRANTABLE_SEND_TOOLS.has(tool))) return fail('This agent has no way to email yet. Connect your mail first.');
      const people = Array.isArray(input.people) ? input.people.filter((item): item is string => typeof item === 'string') : [];
      if (!people.length) return fail('Name the people it may email first.');
      const daily = typeof input.daily === 'number' ? Math.round(input.daily) : Math.min(1, found.agent.limits.sendsPerDay);
      const end = resolveAgreementEnd(input, clock(), zone());
      if (!end.ok) return fail(end.why);
      const now = clock();
      const fingerprint = await grantFingerprint(found.tic.id, found.agent, found.tic.about ?? '');
      const made = newGrant(found.agent, { id: newId('grant'), tic: found.tic.id, channel: 'email', recipients: people, dailyCap: daily, endsAt: end.endsAt, now, about: found.tic.about ?? '', fingerprint });
      if (!made.ok) return fail(made.reason);
      const grants = (await loadGrants(found.tic.id)).map((grant) => (grant.revokedAt === undefined ? revokeGrant(grant, now) : grant));
      await saveGrants(found.tic.id, [...grants, made.grant]);
      await putAgent(found.tic.id, { ...stripped(found.agent), paused: false });
      return { text: `Agreed. ${found.agent.name} may email ${made.grant.recipients.join(', ')}, up to ${made.grant.dailyCap} a day, until ${labelOfEnd(made.grant.endsAt, zone())}. Take it back any time. Changing its instructions, tools or people asks again.` };
    },
  };

  const start: TicTool = {
    spec: { name: 'start_agent', description: 'Turn an agent on, so it runs on its schedule. Use when asked to turn it on, start it or resume it. Any email still needs its agreement.', inputSchema: object({ name: { type: 'string', maxLength: 80 } }, []) },
    describe: () => ({ kind: 'routine', preview: 'Turn an agent on, so it runs on its schedule.' }),
    async run(input, context) {
      const found = await agentFor(input, context);
      if (!found) return fail('No agent has that name.');
      await setAgentPaused(found.tic.id, false);
      return { text: `${found.agent.name} is on. It runs on its schedule, and any email still needs your agreement.` };
    },
  };

  return [make, tryIt, compare, change, agree, start, markHandled, listHandled];
}

function stripped(agent: AgentFile): Omit<AgentFile, 'name'> {
  const { name: _name, ...spec } = agent;
  return spec;
}


/**
 * The tap-to-pick next steps under a drafted agent. Each names the agent: a tap sends its words into the chat it was made
 * in, which may hold other agents too. Agreeing to send is offered only when the agent can send.
 */
export function draftChoices(agent: AgentFile): { options: string[]; multi: boolean } {
  const sends = agent.limits.sendsPerDay > 0 || agent.sendsTo.length > 0;
  const name = agent.name;
  return { options: [`Try ${name}`, `Change ${name}`, ...(sends ? [`Agree who ${name} may email`] : []), `Turn on ${name}`], multi: false };
}
