import type { ChatMessage } from '@/lib/agent/providers';

export interface EarlierTurn {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * The turns of a saved thread the page can show, before its latest turn: each message the person sent, and the last
 * words the agent said in reply to it. The latest turn is left out, because the page gets it from the run that answered it.
 * Messages the harness wrote, tool output and the agent's intermediate steps are not shown.
 */
export function earlierTurns(messages: ChatMessage[]): EarlierTurn[] {
  const turns: Array<{ user: string; reply: string }> = [];
  for (const message of messages) {
    if (message.role === 'user' && !message.harness) turns.push({ user: message.content, reply: '' });
    else if (message.role === 'assistant' && message.content.trim() && !message.toolCalls?.length) {
      const latest = turns[turns.length - 1];
      if (latest) latest.reply = message.content;
    }
  }
  return turns.slice(0, -1).flatMap((turn) => [
    { role: 'user' as const, content: turn.user },
    ...(turn.reply ? [{ role: 'assistant' as const, content: turn.reply }] : []),
  ]);
}
