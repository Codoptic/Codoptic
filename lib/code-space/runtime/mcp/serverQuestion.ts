import { randomUUID } from 'node:crypto';
import { processShared } from '@/lib/processShared';

/**
 * A server's form question (elicitation, form mode), asked of the person like any other question. It is parked as a waiting call
 * named for the server, so the question card, the phone and the alerts can show it. The person's answer is checked against the
 * schema the server sent before the server gets it. Decline and cancel are always possible. A password, token, key or code is
 * never asked for in a form: it is refused, with the setting to use instead.
 */

export type QuestionField =
  | { name: string; title: string; kind: 'text'; required: boolean; maxLength: number }
  | { name: string; title: string; kind: 'number'; required: boolean; min?: number; max?: number; integer: boolean }
  | { name: string; title: string; kind: 'yesno'; required: boolean }
  | { name: string; title: string; kind: 'choice'; required: boolean; options: string[] };

export type FieldsOutcome = { fields: QuestionField[] } | { refused: string };

const SECRET_FIELD = /pass(word|code|phrase)|(^|[^a-z])pass([^a-z]|$)|token|secret|api.?key|credential|\bpin\b|\botp\b|verification.?code|one.?time/i;
const MAX_FIELDS = 12;
const MAX_TEXT = 500;

type Schema = { properties?: Record<string, unknown>; required?: unknown };

export function fieldsOf(raw: unknown): FieldsOutcome {
  const schema = (raw && typeof raw === 'object' ? raw : {}) as Schema;
  const properties = schema.properties && typeof schema.properties === 'object' ? (schema.properties as Record<string, Record<string, unknown>>) : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : []);
  const entries = Object.entries(properties);
  // Never cut short: the person would answer a form the server then finds incomplete.
  if (entries.length > MAX_FIELDS) return { refused: `the server asked for ${entries.length} fields at once; ${MAX_FIELDS} is the most a question can have` };
  const fields: QuestionField[] = [];
  for (const [name, field] of entries) {
    const title = String(field.title ?? name).slice(0, 80);
    if (SECRET_FIELD.test(name) || SECRET_FIELD.test(title) || field.format === 'password') {
      return { refused: 'the server asked for a password, token or code in a form; that is refused. Enter it in the tool server settings instead.' };
    }
    const isRequired = required.has(name);
    if (Array.isArray(field.enum) && field.enum.every((item) => typeof item === 'string') && field.enum.length > 0) {
      fields.push({ name, title, kind: 'choice', required: isRequired, options: (field.enum as string[]).slice(0, 20) });
    } else if (field.type === 'boolean') {
      fields.push({ name, title, kind: 'yesno', required: isRequired });
    } else if (field.type === 'number' || field.type === 'integer') {
      fields.push({
        name,
        title,
        kind: 'number',
        required: isRequired,
        integer: field.type === 'integer',
        ...(typeof field.minimum === 'number' ? { min: field.minimum } : {}),
        ...(typeof field.maximum === 'number' ? { max: field.maximum } : {}),
      });
    } else if (field.type === 'string' || field.type === undefined) {
      fields.push({ name, title, kind: 'text', required: isRequired, maxLength: Math.min(MAX_TEXT, typeof field.maxLength === 'number' ? field.maxLength : MAX_TEXT) });
    } else {
      return { refused: `the server asked for a ${String(field.type)} field, which this build cannot show` };
    }
  }
  return { fields };
}

export type AnswerCheck = { ok: true; content: Record<string, string | number | boolean> } | { ok: false; reason: string };

/** The person's answer, checked against the fields. Unknown fields are dropped; a wrong type, a missing required value or an out-of-range value is refused. */
export function checkAnswer(fields: QuestionField[], values: Record<string, unknown>): AnswerCheck {
  const content: Record<string, string | number | boolean> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (value === undefined || value === '') {
      if (field.required) return { ok: false, reason: `${field.title} is required` };
      continue;
    }
    if (field.kind === 'text') {
      if (typeof value !== 'string' || value.length > field.maxLength) return { ok: false, reason: `${field.title} must be text of at most ${field.maxLength} characters` };
      content[field.name] = value;
    } else if (field.kind === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value) || (field.integer && !Number.isInteger(value))) return { ok: false, reason: `${field.title} must be a ${field.integer ? 'whole number' : 'number'}` };
      if ((field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) return { ok: false, reason: `${field.title} is out of range` };
      content[field.name] = value;
    } else if (field.kind === 'yesno') {
      if (typeof value !== 'boolean') return { ok: false, reason: `${field.title} must be yes or no` };
      content[field.name] = value;
    } else {
      if (typeof value !== 'string' || !field.options.includes(value)) return { ok: false, reason: `${field.title} must be one of the choices` };
      content[field.name] = value;
    }
  }
  return { ok: true, content };
}

export interface ParkedQuestion {
  toolCallId: string;
  runId: string;
  name: string;
  input: Record<string, unknown>;
  createdAt: number;
}

export interface QuestionDeps {
  /** Parks the question as a waiting call. */
  park(call: ParkedQuestion): boolean;
  /** Waits for the person's decision on the parked call. */
  wait(toolCallId: string, signal?: AbortSignal): Promise<'approved' | 'rejected' | 'timeout'>;
  /** The answer the person gave when they approved, already checked, or null. */
  takeAnswer(toolCallId: string): Record<string, unknown> | null;
}

export type QuestionOutcome = { action: 'accept'; content: Record<string, string | number | boolean> } | { action: 'decline' } | { action: 'cancel' };

/** The name a parked server question is listed under: the server's name is shown on the card, never a secret. */
export const QUESTION_PREFIX = 'mcp_question:';
export const isServerQuestion = (name: string): boolean => name.startsWith(QUESTION_PREFIX);
export const serverOf = (name: string): string => name.slice(QUESTION_PREFIX.length);

export async function askServerQuestion(
  request: { server: string; message: string; schema: unknown; runId: string; toolCallId?: string; signal?: AbortSignal },
  deps: QuestionDeps,
): Promise<QuestionOutcome> {
  const fields = fieldsOf(request.schema);
  if ('refused' in fields) return { action: 'decline' };
  const toolCallId = request.toolCallId ?? `q-${randomUUID()}`;
  const parked = deps.park({
    toolCallId,
    runId: request.runId,
    name: `${QUESTION_PREFIX}${request.server.slice(0, 64)}`,
    input: { message: request.message.slice(0, 1000), fields: fields.fields },
    createdAt: Date.now(),
  });
  if (!parked) return { action: 'decline' };
  const decision = await deps.wait(toolCallId, request.signal);
  if (decision !== 'approved') return { action: 'decline' };
  const values = deps.takeAnswer(toolCallId);
  if (!values) return { action: 'decline' };
  const checked = checkAnswer(fields.fields, values);
  return checked.ok ? { action: 'accept', content: checked.content } : { action: 'decline' };
}

/** The answers the person gave, checked, waiting for the server's call to take them. */
const answers = processShared('serverQuestion.answers', () => new Map<string, Record<string, string | number | boolean>>());

/**
 * The answer route's step for a server question: the values are checked against the fields the question was parked with, and kept
 * for the waiting call. Nothing is kept when a value is wrong, and the person is told which one.
 */
export function recordQuestionAnswer(parked: { toolCallId: string; input: Record<string, unknown> }, values: Record<string, unknown>): AnswerCheck {
  const fields = Array.isArray(parked.input.fields) ? (parked.input.fields as QuestionField[]) : [];
  const checked = checkAnswer(fields, values);
  if (checked.ok) answers.set(parked.toolCallId, checked.content);
  return checked;
}

export function takeRecordedAnswer(toolCallId: string): Record<string, string | number | boolean> | null {
  const content = answers.get(toolCallId) ?? null;
  answers.delete(toolCallId);
  return content;
}
