/**
 * "Undo that" typed in the chat. It is answered without a model: the last change is undone through the store, the same way
 * the Undo button does it. Returns null when the message is not an undo request.
 */
import { undoStep } from '../store';

const UNDO = /^\s*undo(?: that| the last change| it)?[.!]?\s*$/i;

export async function undoFromChat(designId: string, message: string): Promise<{ text: string; ok: boolean } | null> {
  if (!UNDO.test(message)) return null;
  // "That" means the agent's last change in the chat.
  const done = await undoStep(designId, 'agent', `chat-undo-${Date.now()}`);
  if (done.ok) return { ok: true, text: 'Changed: yes. I undid the last change.' };
  if (done.why === 'stale') return { ok: false, text: 'Nothing was undone: the design changed while you typed. Look at it, then ask again.' };
  return { ok: false, text: 'There is no change by the agent to undo.' };
}
