import { readSchedule } from './scheduleWords';
/**
 * Making an agent by talking. A sentence goes to a model, which answers with JSON; that JSON is checked here, field by
 * field, and turned into an agent file. Whatever the model says is data: a value that breaks a rule is dropped or the whole
 * draft falls back to a plain template, so a bad answer never produces an agent with extra powers. Nothing is saved here.
 */
import { START, blankAgent, AGENT_EXAMPLES_MAX, AGENT_INSTRUCTIONS_MAX, AGENT_LIST_MAX, AGENT_NAME_MAX, AGENT_PURPOSE_MAX, renderAgentFile, type AgentFile, type AgentExample } from './agentFile';

/** Asks the model for text. Injected, so tests can answer with fixed JSON. */
export type ModelCall = (prompt: string) => Promise<string>;

/** At most two questions, and only when the answer changes the result. */
export const DRAFT_QUESTIONS_MAX = 2;
const SENDS_PER_DAY_DEFAULT = 1;
const TOOL = /^[a-z][a-z0-9_.:-]{0,63}$/;
const ADDRESS = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;

export interface Draft {
  agent: AgentFile;
  questions: string[];
  /** `model` when the model's answer passed every check, `template` when it did not and a plain draft was made. */
  source: 'model' | 'template';
}

const ask = (sentence: string, connected: readonly string[]) => [
  'Draft an agent for the person. Answer with one JSON object only, with keys:',
  '"name" (short), "purpose" (one line), "instructions" (plain steps), "tools" (array of tool names from this list only: ' + connected.join(', ') + '),',
  '"starts" (array: "asked", "daily HH:MM", "weekdays HH:MM", "weekly DAY HH:MM" (days like mon or mon,wed), "every N minutes" (5 or more), "every N hours", "once YYYY-MM-DDTHH:MM", "watch <name>", "message <channel>"; a schedule the person asked for must be here, never left as "asked"), "sends_to" (array of email addresses the person named),',
  '"sends_per_day" (number, 0 unless it sends), "examples" (up to 3 objects {"input","expected"}), "questions" (up to 2 questions, only if the answer would change the result).',
  'The person said:', sentence,
].join('\n');

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.trim() && value.length <= max && !/[\r\n]/.test(value.trim()) ? value.trim() : null);

function jsonObject(answer: string): Record<string, unknown> | null {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(answer.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function list(value: unknown, keep: (item: string) => boolean): string[] | null {
  if (!Array.isArray(value) || value.length > AGENT_LIST_MAX) return null;
  if (!value.every((item) => typeof item === 'string')) return null;
  return (value as string[]).map((item) => item.trim()).filter((item) => item && keep(item));
}

/** Turns a model answer into a draft, or null when it cannot be trusted at all. Unknown tools are kept: they show as not connected. */
export function draftFromAnswer(answer: string): Draft | null {
  const raw = jsonObject(answer);
  if (!raw) return null;
  const name = text(raw.name, AGENT_NAME_MAX);
  const purpose = text(raw.purpose, AGENT_PURPOSE_MAX);
  const instructions = typeof raw.instructions === 'string' ? raw.instructions.trim().slice(0, AGENT_INSTRUCTIONS_MAX) : '';
  if (!name || !purpose || !instructions) return null;
  const tools = list(raw.tools, (item) => TOOL.test(item)) ?? [];
  const starts = (list(raw.starts, (item) => START.test(item)) ?? []).filter((item) => item.length > 0);
  const sendsTo = (list(raw.sends_to, (item) => ADDRESS.test(item)) ?? []).map((item) => item.toLowerCase());
  const requested = typeof raw.sends_per_day === 'number' && Number.isInteger(raw.sends_per_day) ? raw.sends_per_day : 0;
  // Sending needs a daily count, so a draft that names people gets a small one the person can change.
  const sendsPerDay = sendsTo.length ? Math.min(Math.max(requested, SENDS_PER_DAY_DEFAULT), 100) : 0;
  const examples: AgentExample[] = [];
  if (Array.isArray(raw.examples)) {
    for (const item of raw.examples.slice(0, AGENT_EXAMPLES_MAX)) {
      if (item && typeof item === 'object') {
        const input = text((item as Record<string, unknown>).input, 300);
        const expected = text((item as Record<string, unknown>).expected, 300);
        if (input && expected) examples.push({ input, expected });
      }
    }
  }
  // A start the words cannot turn into a time is asked about, never guessed: the draft says what it could not read.
  const unreadable = (list(raw.starts, () => true) ?? []).filter((item) => !START.test(item));
  const asked = unreadable.length
    ? [`When should it run? I could not turn “${unreadable[0]!.slice(0, 60)}” into a time. Try “every Monday at 09:00”, “every 4 hours” or “once on 2027-01-15T09:00”.`]
    : [];
  const questions = [...asked, ...(list(raw.questions, () => true) ?? []).map((item) => item.slice(0, 200))].slice(0, DRAFT_QUESTIONS_MAX);
  return {
    agent: blankAgent({
      name,
      purpose,
      instructions,
      tools,
      starts: starts.length ? starts : ['asked'],
      sendsTo,
      limits: { minutes: 15, steps: 30, sendsPerDay },
      examples,
    }),
    questions,
    source: 'model',
  };
}

const SCHEDULE_WORDS = /^(every|each|daily|weekly|weekdays?|weekends?|monthly|on|at|by|tomorrow|tonight|today|morning|evening|afternoon|please|then|monday|tuesday|wednesday|thursday|friday|saturday|sunday|am|pm|\d[\d:.]*(am|pm)?)$/i;

/**
 * A short name for a draft that was not written by the model: the words of the job, without the when and without
 * trailing punctuation, so the Try button and the list show "Look at my open" rather than "Every Monday at 9 am,".
 */
export function nameFromSentence(sentence: string): string {
  const words = sentence.trim().replace(/[\s.,;:!?]+$/g, '').split(/\s+/).filter(Boolean);
  let start = 0;
  while (start < words.length - 1 && SCHEDULE_WORDS.test((words[start] ?? '').replace(/,$/, ''))) start += 1;
  const picked = words.slice(start, start + 4).map((word) => word.replace(/[,;:]+$/g, '')).join(' ');
  return picked.charAt(0).toUpperCase() + picked.slice(1);
}

/** The plain draft used when the model's answer fails. It does what the sentence says and nothing more. */
export function templateDraft(sentence: string): Draft {
  const trimmed = sentence.trim().slice(0, AGENT_PURPOSE_MAX);
  const name = nameFromSentence(trimmed).slice(0, AGENT_NAME_MAX) || 'New agent';
  return { agent: blankAgent({ name, purpose: trimmed, instructions: trimmed.slice(0, AGENT_INSTRUCTIONS_MAX) }), questions: [], source: 'template' };
}

/** Drafts an agent from one sentence. A failed or unusable model answer gives the template, never an error with no draft. */
/**
 * The draft. The schedule the person named is read in code and kept, whatever the model answered. `personal` is the schedule
 * from the person's own recent messages (null when they named none); without it the sentence itself is read.
 */
export async function draftAgent(sentence: string, connected: readonly string[], model: ModelCall, personal?: { start: string } | null): Promise<Draft> {
  const draft = await draftWithModel(sentence, connected, model);
  const named = personal !== undefined ? personal : readSchedule(sentence);
  return named ? { ...draft, agent: { ...draft.agent, starts: [named.start] } } : draft;
}

async function draftWithModel(sentence: string, connected: readonly string[], model: ModelCall): Promise<Draft> {
  try {
    const draft = draftFromAnswer(await model(ask(sentence, connected)));
    if (draft) return draft;
  } catch {
    // A failed model call falls through to the plain draft below.
  }
  return templateDraft(sentence);
}

export interface Revision {
  /** The changed agent, with one more version. */
  agent: AgentFile;
  /** The version before the change, kept so the person can go back. */
  previous: AgentFile;
}

/** A change such as "make it weekly" or "stop it reading newsletters". Only the model's answer for this change is used. */
/** The start the person's words name, read in code (see scheduleWords.ts), or null. */
export function scheduleFromWords(words: string): string | null {
  return readSchedule(words)?.start ?? null;
}

export async function reviseAgent(current: AgentFile, change: string, connected: readonly string[], model: ModelCall, personal?: { start: string } | null): Promise<Revision | { error: string }> {
  const prompt = [
    'Change the agent below as the person asks. Answer with one JSON object only, with the same keys as the agent:',
    '"name", "purpose", "instructions", "tools" (names from this list: ' + connected.join(', ') + '), "starts" (array: "asked", "daily HH:MM", "weekdays HH:MM", "weekly DAY HH:MM", "every N minutes", "every N hours", "once YYYY-MM-DDTHH:MM", "watch <name>", "message <channel>"; a schedule the person asked for must be here), "sends_to", "sends_per_day", "examples".',
    'The agent now:', renderAgentFile(current), 'The change:', change,
  ].join('\n');
  let draft: Draft | null = null;
  try {
    draft = draftFromAnswer(await model(prompt));
  } catch {
    draft = null;
  }
  if (!draft) return { error: 'Tic could not make that change. The agent is unchanged; try saying it another way.' };
  // A schedule the person named is kept even when the model left it out as "asked".
  const named = personal !== undefined ? personal : readSchedule(change);
  const starts = named ? [named.start] : draft.agent.starts;
  // Examples are kept unless the answer gives new ones: a change in words is not a reason to lose what the person had.
  const examples = draft.agent.examples.length ? draft.agent.examples : current.examples;
  const agent: AgentFile = { ...draft.agent, examples, starts, version: current.version + 1, model: current.model, privateOnMac: current.privateOnMac, servers: current.servers, skills: current.skills, reports: current.reports, ends: current.ends };
  return { agent, previous: current };
}
