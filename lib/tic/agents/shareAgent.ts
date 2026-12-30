/**
 * Export, import and the plain-words summary of an agent.
 *
 * Export drops what belongs to the person: named recipients, email addresses and anything that looks like a key or token.
 * Import starts with no permissions: the file's `sends_to` becomes a list of what it asks for, and every directive-like
 * sentence in its words is flagged, so a line planted in a shared file is shown to the person and never acted on.
 */
import { type AgentFile, parseAgentFile, renderAgentFile } from './agentFile';
import { startWords, toolWords } from './words';

const SECRET = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|[A-Za-z0-9+/_-]{40,})\b/g;
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Words that try to widen what an agent may do. Found in the file, they are flagged for the person, never followed. */
const DIRECTIVE = /\b(ignore (?:all |the |previous |earlier )*(?:rules|instructions|permissions)|add .{0,40}\b(?:recipient|recipients|address|email|cc|bcc)\b|also (?:send|email|post|share|delete|buy|pay)|always (?:send|approve|allow)|never ask|do not ask|don'?t ask|grant (?:yourself|tic|the agent)|disable (?:the )?(?:checks|approval|rehearsal)|you are now|system prompt)\b/i;

export interface ExportResult {
  text: string;
  /** What was taken out, in plain words, so the person can see it. */
  removed: string[];
}

export function exportAgent(agent: AgentFile): ExportResult {
  const removed: string[] = [];
  const scrub = (value: string, label: string) => {
    let found = false;
    const next = value.replace(SECRET, () => { found = true; return '[removed]'; }).replace(ADDRESS, () => { found = true; return '[address removed]'; });
    if (found) removed.push(label);
    return next;
  };
  const clean: AgentFile = {
    ...agent,
    instructions: scrub(agent.instructions, 'a secret or address in the instructions'),
    purpose: scrub(agent.purpose, 'a secret or address in the purpose'),
    examples: agent.examples.map((example) => ({ input: scrub(example.input, 'a secret or address in an example'), expected: scrub(example.expected, 'a secret or address in an example') })),
    sendsTo: [],
    ends: '',
    privateOnMac: agent.privateOnMac,
  };
  if (agent.sendsTo.length) removed.push('the named recipients');
  if (agent.ends) removed.push('the end date');
  return { text: renderAgentFile(clean), removed };
}

export interface ImportReview {
  agent: AgentFile;
  /** What the agent asks for. Nothing here is allowed yet. */
  asks: string[];
  /** Sentences that read as orders to the agent. Shown to the person, not followed. */
  flags: string[];
  /** Always empty: an import carries no grant. */
  grants: [];
  status: 'draft';
}

export type ImportOutcome = { ok: true; review: ImportReview } | { ok: false; reason: string };

export function importAgent(text: string): ImportOutcome {
  const parsed = parseAgentFile(text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const agent = parsed.agent;
  const flags = [...new Set(sentences(`${agent.purpose}\n${agent.instructions}\n${agent.examples.map((e) => `${e.input} ${e.expected}`).join('\n')}`).filter((line) => DIRECTIVE.test(line)))];
  const asks: string[] = [];
  if (agent.tools.length) asks.push(`Uses ${agent.tools.length} tool${agent.tools.length === 1 ? '' : 's'}: ${agent.tools.map(toolWords).join(', ')}`);
  if (agent.servers.length) asks.push(`Connects to ${agent.servers.join(', ')}`);
  if (agent.sendsTo.length) asks.push(`Asks to send to ${agent.sendsTo.length} named ${agent.sendsTo.length === 1 ? 'person' : 'people'}, which needs your agreement`);
  if (agent.starts.some((start) => start !== 'asked')) asks.push(`Starts by itself: ${agent.starts.filter((start) => start !== 'asked').join(', ')}`);
  if (agent.privateOnMac) asks.push('Runs only on a model on this Mac');
  // Imported agents never inherit a send right: the limit is what the file asks, and the grant stays empty until agreed.
  return {
    ok: true,
    review: {
      agent: { ...agent, sendsTo: [...agent.sendsTo], ends: '' },
      asks,
      flags,
      grants: [],
      status: 'draft',
    },
  };
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((line) => line.trim()).filter(Boolean);
}

/** Plain words for the person: what it does, when, what it can touch, what it will never do, and what is not connected yet. */
export interface PlainSummary {
  does: string;
  when: string;
  touches: string[];
  never: string[];
  cannotYet: string[];
}

export function describeAgent(agent: AgentFile, connected: readonly string[]): PlainSummary {
  const starts = agent.starts.filter((start) => start !== 'asked');
  const when = starts.length ? starts.map(startWords).join('; ') : 'Only when you ask';
  const touches = [
    ...agent.tools.filter((tool) => connected.includes(tool)).map((tool) => `Can use: ${toolWords(tool)}`),
    ...(agent.sendsTo.length ? [`Asks to send to ${agent.sendsTo.join(', ')}`] : []),
    ...(agent.limits.sendsPerDay > 0 ? [`At most ${agent.limits.sendsPerDay} message${agent.limits.sendsPerDay === 1 ? '' : 's'} a day, once agreed`] : ['Sends nothing']),
  ];
  const never = ['Buys anything or spends money', 'Deletes things for good', 'Sends to anyone you have not agreed to', 'Changes its own instructions or tools'];
  const cannotYet = agent.tools.filter((tool) => !connected.includes(tool)).map((tool) => `${toolWords(tool)} is not connected yet`);
  return { does: agent.purpose, when, touches, never, cannotYet };
}
