import type { OpenAIMessageOut } from './openaiCompat';

/** Messages are folded this many at a time, so the opening stays the same for many turns and a provider can keep it cached. */
const FOLD_STEP = 200;

function asText(message: OpenAIMessageOut): string {
  const { role, content, tool_calls: calls } = message as { role: string; content?: unknown; tool_calls?: Array<{ function: { name: string; arguments: string } }> };
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part.text ?? '[picture]').join('\n') : '';
  const label = role === 'tool' ? 'Tool result' : role === 'assistant' ? 'You' : 'User';
  return [text.trim() && `[${label}] ${text}`, ...(calls ?? []).map((call) => `[You called ${call.function.name}] ${call.function.arguments}`)].filter(Boolean).join('\n');
}

/**
 * A gateway may take only so many messages, however short they are. Beyond `most`, the oldest go as one user message that
 * holds their full text: nothing is left out, and the newest stay as they were. A long goal failed on this at 500
 * (goal-long2, 26 Dec 2026), when NVIDIA's keys were busy and one request went through the gateway.
 */
export function foldOldMessages(messages: OpenAIMessageOut[], most: number): OpenAIMessageOut[] {
  if (messages.length <= most) return messages;
  const opening = messages.findIndex((message) => message.role !== 'system');
  const body = messages.slice(opening);
  // One more goes to the message that holds the rest.
  let count = Math.ceil((messages.length + 1 - most) / FOLD_STEP) * FOLD_STEP;
  // Tool results stay with the call they answer.
  while (count < body.length && body[count]!.role === 'tool') count += 1;
  const folded = body.slice(0, count).map(asText).filter(Boolean).join('\n\n');
  return [
    ...messages.slice(0, opening),
    { role: 'user', content: `The earlier part of this conversation, oldest first. It has already happened: do not do it again.\n\n${folded}` } as OpenAIMessageOut,
    ...body.slice(count),
  ];
}
