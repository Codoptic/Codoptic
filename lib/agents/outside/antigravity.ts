import { AgentProcess, askProgram, findProgram } from './process';
import type { Allowance, OutsideAccess, OutsideAgent, OutsideOpen, OutsideSession, OutsideStatus, OutsideTurn } from './types';

/**
 * The Antigravity CLI (`agy`) in print mode, one message per line in and one event per line out. The format was read from version
 * 1.6.4 as it ran (27 Dec 2026): `init`, then a `step_update` for each step of each kind, then one `result` for the turn.
 */

/** How the program is started. Tests point this at a fake program; the person's copy is found on the PATH. */
export interface AntigravityProgram {
  command: string;
  /** Arguments that go before agy's own, such as a script path for a fake program. */
  lead: string[];
}

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const shown = (value: unknown): string => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

interface Turn { text: string; /** The step whose words are being written: the next step begins another message. */ step?: number; tools: Set<number>; resolve: (outcome: OutsideTurn) => void }

class AntigravitySession implements OutsideSession {
  private proc: AgentProcess | undefined;
  private conversation: string | undefined;
  private turn: Turn | undefined;
  private closed = false;

  constructor(private readonly program: AntigravityProgram, private readonly input: OutsideOpen) {
    this.conversation = input.resume;
    if (input.resume) input.onSignal({ type: 'session', id: input.resume });
    input.signal?.addEventListener('abort', () => void this.close(), { once: true });
  }

  async send(text: string): Promise<OutsideTurn> {
    if (this.closed) return { end: 'failed', text: 'The Antigravity session has ended.', cause: 'other' };
    if (this.turn) throw new Error('A turn is already running.');
    return new Promise((resolve) => {
      this.turn = { text: '', tools: new Set(), resolve };
      this.running().write({ event: 'user', message: { role: 'user', content: text } });
    });
  }

  /** Print mode reads a message only when the turn before it is over. */
  async steer(_text: string): Promise<'now' | 'next'> {
    return 'next';
  }

  /** There is no cancel message: the program goes, and the next message opens the same conversation again. */
  async interrupt(): Promise<void> {
    const proc = this.proc;
    this.proc = undefined;
    this.finish({ end: 'stopped', text: this.turn?.text ?? '' });
    await proc?.stop();
  }

  /** Print mode asks nothing: what its mode does not allow is refused inside the program. */
  async answer(): Promise<void> {}

  async close(): Promise<void> {
    this.closed = true;
    await this.interrupt();
  }

  private running(): AgentProcess {
    if (this.proc) return this.proc;
    const { input } = this;
    const proc: AgentProcess = new AgentProcess({
      command: this.program.command,
      args: [
        ...this.program.lead, '-p=', '--input-format', 'stream-json', '--output-format', 'stream-json', ...accessArgs(input.access, input.readOnly),
        ...(input.model ? ['--model', input.model] : []), ...(input.effort ? ['--effort', input.effort] : []), ...(this.conversation ? ['--conversation', this.conversation] : []),
      ],
      cwd: input.cwd,
      onLine: (value) => {
        if (this.proc === proc && isObj(value)) this.receive(value);
      },
    });
    this.proc = proc;
    void proc.ended.then(() => {
      // Ended by interrupt or close is settled already.
      if (this.proc !== proc) return;
      this.proc = undefined;
      const said = proc.errors.split('\n').filter((line) => /^error/i.test(line)).at(-1) ?? '';
      this.finish({ end: 'failed', text: `Antigravity stopped in the middle of a turn.${said ? ` ${said}` : ''}`, cause: 'other' });
    });
    return proc;
  }

  private receive(value: Json): void {
    if (value.event === 'init') {
      const id = str(value.conversation_id);
      if (id && id !== this.conversation) {
        this.conversation = id;
        this.input.onSignal({ type: 'session', id });
      }
    } else if (value.event === 'step_update' && isObj(value.step_update)) this.step(value.step_update);
    else if (value.event === 'result' && isObj(value.result)) {
      const { status, response, error, finished_reason: reason } = value.result;
      const text = str(response)?.trim() ?? this.turn?.text ?? '';
      if (status === 'SUCCESS') this.finish({ end: 'done', text });
      else if (reason === 'interrupted') this.finish({ end: 'stopped', text });
      else this.finish({ end: 'failed', text: str(error) ?? (text || 'Antigravity could not finish.'), cause: 'other' });
    }
  }

  private step(step: Json): void {
    const { turn } = this;
    const index = num(step.step_index) ?? -1;
    // A helper of its own works in another conversation: its steps count, its words are not the answer.
    const own = !str(step.conversation_id) || step.conversation_id === this.conversation;
    const settled = step.state !== undefined && step.state !== 'ACTIVE' && step.state !== 'PENDING';
    if (step.step_type === 'agent_response') {
      const text = str(step.text_delta);
      if (text && turn && own) {
        const newMessage = turn.step !== index;
        turn.step = index;
        turn.text = newMessage ? text : turn.text + text;
        this.input.onSignal({ type: 'text', text, ...(newMessage ? { newMessage } : {}) });
      }
      const thought = str(step.thinking_delta);
      if (thought && own) this.input.onSignal({ type: 'reasoning', text: thought });
      // Given once, when the reply is complete. What came from the cache is not in its input figure.
      if (isObj(step.usage)) {
        const cached = num(step.usage.cache_read_tokens) ?? 0;
        this.input.onSignal({ type: 'usage', usage: { ...(this.input.model ? { model: this.input.model } : {}), inputTokens: (num(step.usage.input_tokens) ?? 0) + cached, outputTokens: num(step.usage.output_tokens) ?? 0, cachedTokens: cached } });
      }
    } else if (step.step_type === 'tool' && turn) {
      const info = isObj(step.tool_info) ? step.tool_info : {};
      const id = `step-${index}`;
      if (!turn.tools.has(index)) {
        turn.tools.add(index);
        this.input.onSignal({ type: 'tool_start', id, tool: str(step.tool_name) ?? str(info.name) ?? 'tool', input: isObj(info.parameters) ? info.parameters : {} });
      }
      if (settled) this.input.onSignal({ type: 'tool_end', id, output: shown(info.output ?? info.result ?? step.output ?? step.error ?? info.error), failed: step.state !== 'DONE' });
    }
  }

  private finish(outcome: OutsideTurn): void {
    const { turn } = this;
    this.turn = undefined;
    turn?.resolve(outcome);
  }
}

/** `agy usage --json`: it answers from the account and starts no conversation. */
export function readAllowance(text: string, readAt: number): Allowance | null {
  try {
    const data = ((JSON.parse(text) as Json).command as Json).data as { groups?: Array<{ name?: string; buckets?: Json[] }> };
    const windows = (data.groups ?? []).flatMap((group) => (group.buckets ?? []).flatMap((bucket) => {
      const left = num(bucket.remaining_fraction);
      if (left === undefined) return [];
      const resetsAt = Date.parse(str(bucket.reset_time) ?? '');
      const span = { weekly: 'Week', daily: 'Day' }[str(bucket.window) ?? ''] ?? str(bucket.window) ?? 'Limit';
      return [{ name: data.groups!.length > 1 && group.name ? `${span}, ${group.name}` : span, usedPercent: Math.round((1 - left) * 1000) / 10, ...(Number.isFinite(resetsAt) ? { resetsAt } : {}) }];
    }));
    return windows.length ? { windows, readAt } : null;
  } catch {
    return null;
  }
}

export function accessArgs(access: OutsideAccess, readOnly?: boolean): string[] {
  if (readOnly) return ['--mode', 'plan'];
  return access === 'full' ? ['--dangerously-skip-permissions'] : ['--mode', 'auto', '--sandbox'];
}

/** The antigravity adapter. `program` is for tests; by default the `agy` on the PATH is used. */
export function antigravityAgent(program?: AntigravityProgram): OutsideAgent {
  const resolve = async (): Promise<AntigravityProgram | null> => {
    if (program) return program;
    const command = await findProgram(['agy']);
    return command ? { command, lead: [] } : null;
  };
  const notInstalled = (): OutsideStatus => ({ installed: false, signedIn: null, problem: 'The Antigravity CLI (agy) is not installed.', signInCommand: 'agy login' });

  return {
    id: 'antigravity',
    name: 'Antigravity',

    async status(): Promise<OutsideStatus> {
      const found = await resolve();
      if (!found) return notInstalled();
      const version = (await askProgram(found.command, [...found.lead, '--version'])).out.trim().split('\n')[0] || undefined;
      // Exit 0: signed in. Exit 1: signed out, but only from a program that answered its version: a crash also exits 1.
      // Nothing printed is read or kept.
      const check = version ? await askProgram(found.command, [...found.lead, 'login', '--status']) : undefined;
      const signedIn = check?.code === 0 ? true : check?.code === 1 ? false : null;
      return {
        installed: true,
        version,
        signedIn,
        signInCommand: 'agy login',
        ...(signedIn === false ? { problem: 'Not signed in to Antigravity. Run agy login in a terminal.' } : {}),
      };
    },

    async models(): Promise<Array<{ id: string; name: string }>> {
      const found = await resolve();
      if (!found) return [];
      const listed = await askProgram(found.command, [...found.lead, 'models'], 30_000);
      if (listed.code !== 0) return [];
      return listed.out
        .split('\n')
        .map((line) => line.split('\t'))
        .flatMap((parts) => {
          const [id, label = ''] = parts;
          return id && /^[\w.-]+$/.test(id) && parts.length >= 2 ? [{ id, name: label.trim() || id }] : [];
        });
    },

    async allowance(): Promise<Allowance | null> {
      const found = await resolve();
      return found ? readAllowance((await askProgram(found.command, [...found.lead, 'usage', '--json'])).out, Date.now()) : null;
    },

    async open(input: OutsideOpen): Promise<OutsideSession> {
      const found = await resolve();
      if (!found) throw new Error('The Antigravity CLI (agy) is not installed.');
      return new AntigravitySession(found, input);
    },
  };
}

export const antigravity: OutsideAgent = antigravityAgent();
