/**
 * The host's end of the preview port. It opens a channel, hands one end to the frame after it loads, and checks every
 * message in both directions with the core's rules. A hit test asks the frame which element is under a point and waits a
 * short time for the answer; no answer means nothing was hit.
 */
import { checkFrameMessage, checkHostMessage, type FrameMessage, type HostMessage } from '@/lib/codesign/preview';

export interface ChannelLike { port1: MessagePort; port2: MessagePort }

export interface FrameLink {
  /** The element under a point of the board, in board pixels, or null. */
  hitTest(x: number, y: number): Promise<string | null>;
  /** Sends a checked message to the frame. Anything the rules refuse is not sent. */
  send(message: HostMessage): boolean;
  dispose(): void;
}

const ANSWER_MS = 400;

/**
 * Connects to one frame. `createChannel` is injected so tests can use a fake; the editor uses the browser's MessageChannel.
 */
export function openFrameLink(
  frame: HTMLIFrameElement,
  onFrame: (message: FrameMessage) => void,
  createChannel: () => ChannelLike = () => new MessageChannel(),
  answerMs = ANSWER_MS,
): FrameLink {
  let port: MessagePort | null = null;
  let seq = 0;
  const waiting = new Map<number, (id: string | null) => void>();

  const onLoad = () => {
    const channel = createChannel();
    channel.port1.onmessage = (event: MessageEvent) => {
      const message = checkFrameMessage(event.data);
      if (!message) return;
      if (message.type === 'under') {
        const done = waiting.get(message.seq);
        waiting.delete(message.seq);
        done?.(message.id);
        return;
      }
      onFrame(message);
    };
    port = channel.port1;
    frame.contentWindow?.postMessage({ v: 1, type: 'init' }, '*', [channel.port2]);
  };
  frame.addEventListener('load', onLoad);

  const link: FrameLink = {
    hitTest(x, y) {
      if (!port) return Promise.resolve(null);
      const current = ++seq;
      const message = { v: 1 as const, type: 'point' as const, seq: current, x, y };
      if (!link.send(message)) return Promise.resolve(null);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(current);
          resolve(null);
        }, answerMs);
        waiting.set(current, (id) => {
          clearTimeout(timer);
          resolve(id);
        });
      });
    },
    send(message) {
      if (!port || !checkHostMessage(message)) return false;
      port.postMessage(message);
      return true;
    },
    dispose() {
      frame.removeEventListener('load', onLoad);
      port?.close();
      port = null;
      waiting.clear();
    },
  };
  return link;
}
