/**
 * An agent is one Markdown file that holds everything needed to run the same agent again: what it is for, its
 * instructions, the model choice, the tools and servers it may use, when it starts, where it reports, the limits, its end
 * date and examples with what a good result looks like. Front matter holds the settings, one `key: value` per line, with
 * lists and text in JSON so no value can break the block. The body holds the instructions and the examples table.
 *
 * The file never holds a grant, a secret or a recipient the person agreed to. `sends_to` is what the agent asks to send to:
 * a request, not a permission. A grant is kept beside the file, bound to the agent's fingerprint (see grants.ts).
 */

export const AGENT_NAME_MAX = 80;
export const AGENT_PURPOSE_MAX = 300;
export const AGENT_INSTRUCTIONS_MAX = 8_000;
export const AGENT_EXAMPLES_MAX = 10;
export const AGENT_LIST_MAX = 30;
export const AGENT_VERSION_MAX = 10_000;

const NAME_OF_THING = /^[a-z][a-z0-9_.:-]{0,63}$/;
const ADDRESS = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;
/** The one grammar for when an agent starts. Shared by the file reader, the draft and the routine timings. */
export const START = /^(asked|weekdays \d{2}:\d{2}|daily \d{2}:\d{2}|weekly (?:(?:mon|tue|wed|thu|fri|sat|sun)(?:,(?:mon|tue|wed|thu|fri|sat|sun))* )?\d{2}:\d{2}|every \d{1,3} hours?|every \d{1,4} minutes?|once \d{4}-\d{2}-\d{2}T\d{2}:\d{2}|watch [\w .:-]{1,60}|message [\w .:-]{1,40})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface AgentExample {
  input: string;
  expected: string;
}

export interface AgentLimits {
  /** Longest one run may take, in minutes. */
  minutes: number;
  /** Most tool steps one run may take. */
  steps: number;
  /** Most messages it may send in a day. Zero means it sends nothing. */
  sendsPerDay: number;
}

export interface AgentFile {
  name: string;
  version: number;
  purpose: string;
  instructions: string;
  /** A model id as Tic's settings name it, or empty for the person's default. */
  model: string;
  /** When yes, the agent runs only on a model on this Mac. */
  privateOnMac: boolean;
  tools: string[];
  servers: string[];
  skills: string[];
  /** What starts it: `asked`, `daily 09:00`, `weekdays 09:00`, `watch <name>`, or `message <channel>`. */
  starts: string[];
  /** Where it reports: `app` or a channel name. */
  reports: string;
  /** Recipients it asks to send to. A request only: nothing is allowed until a grant is agreed. */
  sendsTo: string[];
  limits: AgentLimits;
  /** Last day it may run, as YYYY-MM-DD, or empty for no end. */
  ends: string;
  examples: AgentExample[];
}

/** An agent kept on a named Tic: the file's settings without the name, which is the Tic's own. */
export type AgentSpec = Omit<AgentFile, 'name'>;

export const DEFAULT_LIMITS: AgentLimits = { minutes: 15, steps: 30, sendsPerDay: 0 };

export type ParsedAgent = { ok: true; agent: AgentFile } | { ok: false; reason: string };

const KEYS = ['name', 'version', 'purpose', 'model', 'private_on_mac', 'tools', 'servers', 'skills', 'starts', 'reports', 'sends_to', 'minutes', 'steps', 'sends_per_day', 'ends'] as const;

const oneLine = (value: string) => !/[\r\n]/.test(value);

/** The file as text. Values are checked again on the way in, so a hand-made file cannot skip a rule. */
export function renderAgentFile(agent: AgentFile): string {
  const front = [
    '---',
    `name: ${JSON.stringify(agent.name)}`,
    `version: ${agent.version}`,
    `purpose: ${JSON.stringify(agent.purpose)}`,
    `model: ${JSON.stringify(agent.model)}`,
    `private_on_mac: ${agent.privateOnMac ? 'yes' : 'no'}`,
    `tools: ${JSON.stringify(agent.tools)}`,
    `servers: ${JSON.stringify(agent.servers)}`,
    `skills: ${JSON.stringify(agent.skills)}`,
    `starts: ${JSON.stringify(agent.starts)}`,
    `reports: ${JSON.stringify(agent.reports)}`,
    `sends_to: ${JSON.stringify(agent.sendsTo)}`,
    `minutes: ${agent.limits.minutes}`,
    `steps: ${agent.limits.steps}`,
    `sends_per_day: ${agent.limits.sendsPerDay}`,
    `ends: ${JSON.stringify(agent.ends)}`,
    '---',
  ];
  const rows = agent.examples.map((example) => `| ${cell(example.input)} | ${cell(example.expected)} |`);
  const examples = rows.length ? ['| input | expected |', '| :- | :- |', ...rows].join('\n') : '';
  return `${front.join('\n')}\n\n## Instructions\n\n${agent.instructions.trim()}\n\n## Examples\n\n${examples}\n`;
}

const cell = (value: string) => value.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

function unescapeCell(value: string): string {
  return value.trim().replace(/\\\|/g, '|');
}

function splitRow(line: string): string[] | null {
  if (!line.startsWith('|') || !line.endsWith('|')) return null;
  const inner = line.slice(1, -1);
  const cells: string[] = [];
  let current = '';
  for (let at = 0; at < inner.length; at += 1) {
    const char = inner[at];
    if (char === '\\' && inner[at + 1] === '|') {
      current += '\\|';
      at += 1;
    } else if (char === '|') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map(unescapeCell);
}

function readValue(raw: string): unknown {
  const value = raw.trim();
  if (value === 'yes' || value === 'no') return value === 'yes';
  if (/^-?\d+$/.test(value)) return Number(value);
  return JSON.parse(value);
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Reads a file back. Anything that does not match the rules is refused with the reason, never repaired silently. */
export function parseAgentFile(text: string): ParsedAgent {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalised.split('\n');
  if (lines[0] !== '---') return { ok: false, reason: 'The file must start with a --- line.' };
  const close = lines.indexOf('---', 1);
  if (close < 0) return { ok: false, reason: 'The settings block is not closed by a --- line.' };
  const values = new Map<string, unknown>();
  for (const line of lines.slice(1, close)) {
    const match = /^([a-z_]+): (.*)$/.exec(line);
    if (!match) return { ok: false, reason: `Unreadable setting: ${line.slice(0, 40)}` };
    const key = match[1] ?? '';
    if (!(KEYS as readonly string[]).includes(key)) return { ok: false, reason: `Unknown setting: ${key}` };
    try {
      values.set(key, readValue(match[2] ?? ''));
    } catch {
      return { ok: false, reason: `The value of ${key} is not valid.` };
    }
  }
  const get = (key: string) => values.get(key);
  const name = get('name');
  if (typeof name !== 'string' || !name.trim() || name.length > AGENT_NAME_MAX || !oneLine(name)) return { ok: false, reason: `The name must be 1 to ${AGENT_NAME_MAX} characters.` };
  const purpose = get('purpose');
  if (typeof purpose !== 'string' || purpose.length > AGENT_PURPOSE_MAX || !oneLine(purpose)) return { ok: false, reason: `The purpose must be one line of at most ${AGENT_PURPOSE_MAX} characters.` };
  const model = get('model') ?? '';
  if (typeof model !== 'string' || model.length > 160) return { ok: false, reason: 'The model is not valid.' };
  const tools = get('tools') ?? [];
  const servers = get('servers') ?? [];
  const skills = get('skills') ?? [];
  const starts = get('starts') ?? ['asked'];
  const sendsTo = get('sends_to') ?? [];
  for (const list of [tools, servers, skills, starts, sendsTo]) if (!strings(list) || list.length > AGENT_LIST_MAX) return { ok: false, reason: `A list has more than ${AGENT_LIST_MAX} items or is not a list of text.` };
  if (!(tools as string[]).every((tool) => NAME_OF_THING.test(tool))) return { ok: false, reason: 'A tool name is not valid.' };
  if (!(servers as string[]).every((server) => NAME_OF_THING.test(server))) return { ok: false, reason: 'A server name is not valid.' };
  if (!(skills as string[]).every((skill) => NAME_OF_THING.test(skill))) return { ok: false, reason: 'A skill name is not valid.' };
  if (!(starts as string[]).every((start) => START.test(start))) return { ok: false, reason: 'A start is not one of: asked, daily HH:MM, weekdays HH:MM, weekly [day,day] HH:MM, every N hours, once YYYY-MM-DDTHH:MM, watch, message.' };
  if (!(sendsTo as string[]).every((address) => ADDRESS.test(address))) return { ok: false, reason: 'A recipient is not an email address.' };
  const reports = get('reports') ?? 'app';
  if (typeof reports !== 'string' || !oneLine(reports) || reports.length > 40) return { ok: false, reason: 'Where it reports is not valid.' };
  const minutes = get('minutes') ?? DEFAULT_LIMITS.minutes;
  const steps = get('steps') ?? DEFAULT_LIMITS.steps;
  const sendsPerDay = get('sends_per_day') ?? DEFAULT_LIMITS.sendsPerDay;
  if (!inRange(minutes, 1, 1440) || !inRange(steps, 1, 200) || !inRange(sendsPerDay, 0, 100)) return { ok: false, reason: 'A limit is out of range (minutes 1 to 1440, steps 1 to 200, sends a day 0 to 100).' };
  const ends = get('ends') ?? '';
  if (typeof ends !== 'string' || (ends && !ISO_DATE.test(ends))) return { ok: false, reason: 'The end date must be YYYY-MM-DD or empty.' };
  const version = get('version') ?? 1;
  if (!inRange(version, 1, AGENT_VERSION_MAX)) return { ok: false, reason: 'The version is not valid.' };
  const body = parseBody(lines.slice(close + 1).join('\n'));
  if (!body.ok) return body;
  return {
    ok: true,
    agent: {
      name: name.trim(),
      version: version as number,
      purpose,
      instructions: body.instructions,
      model: model as string,
      privateOnMac: get('private_on_mac') === true,
      tools: tools as string[],
      servers: servers as string[],
      skills: skills as string[],
      starts: starts as string[],
      reports,
      sendsTo: (sendsTo as string[]).map((address) => address.toLowerCase()),
      limits: { minutes: minutes as number, steps: steps as number, sendsPerDay: sendsPerDay as number },
      ends,
      examples: body.examples,
    },
  };
}

const inRange = (value: unknown, low: number, high: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;

function parseBody(body: string): { ok: true; instructions: string; examples: AgentExample[] } | { ok: false; reason: string } {
  const instructionsAt = body.indexOf('## Instructions\n');
  const examplesAt = body.indexOf('\n## Examples');
  if (instructionsAt < 0 || examplesAt < 0) return { ok: false, reason: 'The file needs an Instructions part and an Examples part.' };
  const instructions = body.slice(instructionsAt + '## Instructions\n'.length, examplesAt).trim();
  if (!instructions) return { ok: false, reason: 'The instructions are empty.' };
  if (instructions.length > AGENT_INSTRUCTIONS_MAX) return { ok: false, reason: `The instructions are longer than ${AGENT_INSTRUCTIONS_MAX} characters.` };
  const examples: AgentExample[] = [];
  for (const line of body.slice(examplesAt).split('\n')) {
    const cells = splitRow(line.trim());
    if (!cells || cells.length !== 2 || cells[0] === 'input' || /^:?-+/.test(cells[0] ?? '')) continue;
    if (cells[0]) examples.push({ input: cells[0], expected: cells[1] ?? '' });
  }
  if (examples.length > AGENT_EXAMPLES_MAX) return { ok: false, reason: `At most ${AGENT_EXAMPLES_MAX} examples.` };
  return { ok: true, instructions, examples };
}

/** A new draft with safe defaults: no tools, no recipients, no sends. */
export function blankAgent(overrides: Partial<AgentFile> & Pick<AgentFile, 'name' | 'purpose' | 'instructions'>): AgentFile {
  return {
    version: 1,
    model: '',
    privateOnMac: false,
    tools: [],
    servers: [],
    skills: [],
    starts: ['asked'],
    reports: 'app',
    sendsTo: [],
    limits: { ...DEFAULT_LIMITS },
    ends: '',
    examples: [],
    ...overrides,
  };
}
