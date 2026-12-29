/**
 * Hands a task to another of the person's Tics. The receiving Tic runs it in its own chat under its own rules; the work is
 * done by service.ts (handOver), which holds the chain, the queue and the taint. This tool only asks, with words the model chose.
 */
import type { ToolSpec } from '@/lib/agent/providers/types';
import { object, text, type TicTool } from '../tool';

/** Most times one task may be handed on, from Tic to Tic. */
export const MAX_HANDS = 3;
export const HAND_TASK_CHARS = 2_000;
export const HAND_CONTEXT_CHARS = 4_000;

const spec: ToolSpec = {
  name: 'hand_to_tic',
  description: 'Hand a task to another of the person’s Tics, by the name they use, when they ask you to pass something on (“ask Sam to …”). That Tic does it in its own chat under its own rules and sends the result back here. It cannot see this chat, so give the whole task and any context it needs.',
  inputSchema: object({
    to: { type: 'string', description: 'The other Tic’s name, as the person uses it.' },
    task: { type: 'string', description: 'The task, in full.' },
    context: { type: 'string', description: 'Facts from this chat that the other Tic needs.' },
  }, ['to', 'task']),
};

export function handoffTools(): TicTool[] {
  return [{
    spec,
    // Kind 'routine': allowed when the chat is clean, asks when it holds outside words. The card shows the whole text.
    describe: (input) => ({ kind: 'routine', target: text(input.to, 60), preview: `Hand to ${text(input.to, 60) || 'another Tic'}: ${text(input.task, HAND_TASK_CHARS)}${text(input.context, HAND_CONTEXT_CHARS) ? `\n\nContext: ${text(input.context, HAND_CONTEXT_CHARS)}` : ''}` }),
    run: async (input, context) => {
      const to = text(input.to, 60);
      const task = text(input.task, HAND_TASK_CHARS);
      if (!to || !task) return { text: 'Name the Tic, and say what it should do.', failed: true };
      if (!context.handoff) return { text: 'Tic cannot hand a task on from here.', failed: true };
      const context_ = text(input.context, HAND_CONTEXT_CHARS);
      return context.handoff.hand({ to, task, ...(context_ ? { context: context_ } : {}) });
    },
  }];
}
