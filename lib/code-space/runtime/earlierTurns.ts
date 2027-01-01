import type { ChatMessage } from '@/lib/agent/providers';
import { CONSTITUTION_HEADER, requestPartOf, withoutNewestNote } from './compactionEngine';
import { planRequestOf } from './planAgentLoop';
import { steerWords } from './steerQueue';

export interface EarlierTurn {
  role: 'user' | 'assistant';
  content: string;
}

const RULES_END = '\n\n---\n\n';
const TASK_LABEL = 'Task: ';

/** What the person typed, without what Codoptic put around it: the project's rules in front, the files and notes behind, the line that says it came mid-run. */
function typed(content: string): string {
  let text = content;
  // The rules are often Markdown with rules of their own, so the last one ends them.
  if (text.startsWith(CONSTITUTION_HEADER)) text = text.includes(RULES_END) ? text.slice(text.lastIndexOf(RULES_END) + RULES_END.length) : '';
  const planned = planRequestOf(text);
  if (planned !== null) return planned.trim();
  const words = steerWords(text) ?? withoutNewestNote(text);
  const asked = requestPartOf(words);
  // Only a conversation's first message has files behind it, and only that one is labelled "Task:" (contextAssembler.ts).
  return (asked !== words && asked.startsWith(TASK_LABEL) ? asked.slice(TASK_LABEL.length) : asked).trim();
}

/**
 * The turns of a saved thread the page can show, before its latest turn: each message the person sent, and the last
 * words the agent said in reply to it. `latest` is the request of the run the page already shows: that message and all after it are
 * left out, and nothing is when the thread does not hold it yet, as while a run that just began has not been saved.
 * Messages the harness wrote, tool output and the agent's intermediate steps are not shown.
 */
export function earlierTurns(messages: ChatMessage[], latest: string): EarlierTurn[] {
  const turns: Array<{ user: string; reply: string }> = [];
  for (const message of messages) {
    if (message.role === 'user' && !message.harness) turns.push({ user: typed(message.content), reply: '' });
    else if (message.role === 'assistant' && message.content.trim() && !message.toolCalls?.length) {
      const latest = turns[turns.length - 1];
      if (latest) latest.reply = message.content;
    }
  }
  const shown = turns.map((turn) => turn.user).lastIndexOf(latest.trim());
  return (shown < 0 ? turns : turns.slice(0, shown)).flatMap((turn) => [
    ...(turn.user ? [{ role: 'user' as const, content: turn.user }] : []),
    ...(turn.reply ? [{ role: 'assistant' as const, content: turn.reply }] : []),
  ]);
}
