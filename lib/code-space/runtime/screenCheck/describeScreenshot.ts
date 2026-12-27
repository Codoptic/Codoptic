import { promises as fs } from 'node:fs';
import { chatTurnWithTools, type ProviderSession } from '@/lib/agent/providers';
import type { ChatMessage } from '@/lib/agent/providers/types';
import type { ScreenShot } from './runScreenCheck';

/**
 * Describes one page picture in words for the agent. It goes through the provider's picture path: a message that carries the
 * picture, which the provider reads with a vision model or takes directly. The caller asks once per run, and never for more
 * than one picture.
 */

/** The largest picture a provider takes (lib/code-space/runtime/tools/richRead.ts sends at most this). */
const PICTURE_SEND_BYTES = 3.5 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 1_500;

const ASK = `Describe this screenshot of a web page for a developer who cannot see it.
Say what is shown: the main content, every piece of text that is visible and readable, and the layout. Say what looks cut off, overlapping, out of place or empty. Say plainly anything you cannot make out. If you cannot see a picture at all, say that and stop. Do not give advice.`;

export async function describeScreenshot(input: { session: ProviderSession; shot: ScreenShot; signal?: AbortSignal }): Promise<string | null> {
  const bytes = await fs.readFile(input.shot.path).catch(() => null);
  if (!bytes || bytes.length === 0) return null;
  if (bytes.length > PICTURE_SEND_BYTES) return null;
  const message: ChatMessage = {
    role: 'user',
    content: `${ASK}\n\nThe picture is ${input.shot.route} at ${input.shot.width} px wide.`,
    images: [{ mediaType: 'image/png', data: bytes.toString('base64') }],
  };
  const turn = await chatTurnWithTools(input.session, [message], [], { signal: input.signal, maxTokens: 1_200, usage: { kind: 'picture', agent: 'codoptic' } });
  const text = (turn.text ?? '').trim();
  return text ? text.slice(0, MAX_DESCRIPTION_CHARS) : null;
}
