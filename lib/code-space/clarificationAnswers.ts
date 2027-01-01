import type { CodeSpaceClarifyingQuestion } from './core';
import { extractBuildPlanPath } from './planBuild';

const HEADING = 'Plan clarification answers:';

/** A question the person passed over. The agent takes its own suggestion, and says so, instead of asking again. */
export const LEFT_TO_AGENT = '(left to you: use your best judgement and say what you chose)';

/** The message that carries a person's answers back to the agent. The page and the alerts send the same words. */
export function formatClarificationAnswers(questions: CodeSpaceClarifyingQuestion[], answers: Record<string, string[]>): string {
  const lines = questions.map((question, index) => `${index + 1}. ${question.question}\nAnswer: ${(answers[question.id] ?? []).join(', ') || LEFT_TO_AGENT}`);
  return [HEADING, '', ...lines].join('\n');
}

/** How the message begins that carries a run on after the server restarted (goalResume.ts). */
export const RESTART_HEADING = 'The server stopped part-way through and has started again.';

/** How the message begins that wakes a conversation after a wait (runtime/wakes/dispatcher.ts). */
export const WAKE_HEADING = 'You are awake again.';
/** How a message from another run begins (runtime/runMessages.ts). */
export const RUN_MESSAGE_HEADING = 'Message from another run.';

/** What the person wants done: their latest message, looking past ones that only answer the agent's questions, say to build its plan, or restart the run. */
export function askedFor(messages: ReadonlyArray<{ role: string; content: string }>): string {
  const said = messages.filter((message) => message.role === 'user').map((message) => message.content);
  const asked = said.findLast((text) => !text.startsWith(HEADING) && !text.startsWith(RESTART_HEADING) && !text.startsWith(WAKE_HEADING) && !text.startsWith(RUN_MESSAGE_HEADING) && !extractBuildPlanPath(text)) ?? said.at(-1) ?? '';
  // A restart that had to give the request again adds its note below it.
  const note = asked.indexOf(`\n\n${RESTART_HEADING}`);
  return note > 0 ? asked.slice(0, note) : asked;
}

/**
 * The part of one message that is the person's own words, or undefined when none of it is: a wake, a note from another run, or a
 * restart note on its own. A request with a restart note below it keeps only the request above the note. Answers to the agent's
 * questions are the person's words and stay. Other people's comments and check names reach the runtime inside wake messages.
 */
export function personsPart(text: string): string | undefined {
  if (text.startsWith(WAKE_HEADING) || text.startsWith(RUN_MESSAGE_HEADING) || text.startsWith(RESTART_HEADING)) return undefined;
  const note = text.indexOf(`\n\n${RESTART_HEADING}`);
  return note > 0 ? text.slice(0, note) : text;
}

/** The person's own words among these texts, in order (see personsPart). */
export function personsWords(texts: readonly string[]): string[] {
  return texts.map(personsPart).filter((text): text is string => text !== undefined);
}

/** The person's own words in a conversation's messages, in order: their messages without wake, run and restart messages. */
export function saidByPerson(messages: ReadonlyArray<{ role: string; content: string }>): string[] {
  return personsWords(messages.filter((message) => message.role === 'user').map((message) => message.content));
}

/** What the person said to start a run, when that was answers to the agent's questions and not a request. For lists that show plain text. */
export function answersSaid(messages: ReadonlyArray<{ role: string; content: string }>): string | undefined {
  const last = messages.findLast((message) => message.role === 'user')?.content;
  if (!last?.startsWith(HEADING)) return undefined;
  return readableAnswers(last).replaceAll(LEFT_TO_AGENT, 'You decide').replace(/\n\n\*\*([\s\S]*?)\*\*/g, '\n$1');
}

/** The same message as a person reads it: each question, then what they chose. Any other text is returned as it is. */
export function readableAnswers(text: string): string {
  if (!text.startsWith(HEADING)) return text;
  return text
    .slice(HEADING.length)
    .trim()
    .split(/\n(?=\d+\. )/)
    .map((item) => item.replace(/^\d+\. /, '').replace(/\nAnswer: (?:Other: )?([\s\S]*)$/, '\n\n**$1**'))
    .join('\n\n');
}

export function questionLabels(question: CodeSpaceClarifyingQuestion): string[] {
  return question.options?.length ? question.options.map((option) => option.label) : question.choices;
}

/**
 * What a typed answer picks: an option's number, several numbers where several are allowed, or an option's own words.
 * Anything else is the person's own answer. Null when a number names no option, so it is asked again and never guessed.
 */
export function readClarificationAnswer(question: CodeSpaceClarifyingQuestion, text: string): string[] | null {
  const labels = questionLabels(question);
  const said = text.trim();
  if (!said) return null;
  const exact = labels.find((label) => label.trim().toLowerCase() === said.toLowerCase());
  if (exact) return [exact];
  if (labels.length && /^\d{1,2}([\s,]+\d{1,2})*[.)]?$/.test(said)) {
    const numbers = [...new Set(said.match(/\d+/g)!.map(Number))];
    if (numbers.some((number) => number < 1 || number > labels.length)) return null;
    if (numbers.length > 1 && !question.allowMultiple) return null;
    return numbers.map((number) => labels[number - 1]!);
  }
  return [`Other: ${said}`];
}
