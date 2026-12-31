/**
 * The host's end of the preview port. A frame may finish loading before the host is listening, so the host keeps offering a
 * fresh channel until the frame answers "ready" on one of them. Every message is checked with the core's rules in both
 * directions. A hit test asks the frame which element is under a point and waits a short time for the answer.
 */
import { checkFrameMessage, checkHostMessage, type FrameMessage, type HostMessage } from '@/lib/codesign/preview';

export interface ChannelLike { port1: MessagePort; port2: MessagePort }

export interface FrameLink {
  /** The element under a point of the board, in board pixels, or null. */
  hitTest(x: number, y: number): Promise<string | null>;
  /** The character offset in an element's words under a point, or null when the point is not on its words. */
  caretAt(id: string, x: number, y: number): Promise<number | null>;
  /** Sends a checked message to the frame. Anything the rules refuse is not sent. */
  send(message: HostMessage): boolean;
  /** True once the frame has answered on the port. */
  readonly ready: boolean;
  dispose(): void;
}

const ANSWER_MS = 400;
const RETRY_MS = 250;
const TRIES = 60;

export function openFrameLink(
  frame: HTMLIFrameElement,
  onFrame: (message: FrameMessage) => void,
  createChannel: () => ChannelLike = () => new MessageChannel(),
  answerMs = ANSWER_MS,
  retryMs = RETRY_MS,
): FrameLink {
  let port: MessagePort | null = null;
  let seq = 0;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const waiting = new Map<number, (id: string | null) => void>();
  const waitingCaret = new Map<number, (offset: number | null) => void>();

  const offer = () => {
    timer = null;
    if (port || disposed || tries++ >= TRIES) return;
    const channel = createChannel();
    channel.port1.onmessage = (event: MessageEvent) => {
      const message = checkFrameMessage(event.data);
      if (!message) return;
      if (!port) {
        if (message.type !== 'ready') return;
        port = channel.port1;
        return;
      }
      if (channel.port1 !== port) return;
      if (message.type === 'at') {
        const done = waitingCaret.get(message.seq);
        waitingCaret.delete(message.seq);
        done?.(message.offset);
        return;
      }
      if (message.type === 'under') {
        const done = waiting.get(message.seq);
        waiting.delete(message.seq);
        done?.(message.id);
        return;
      }
      onFrame(message);
    };
    frame.contentWindow?.postMessage({ v: 1, type: 'init' }, '*', [channel.port2]);
    timer = setTimeout(offer, retryMs);
  };
  // A frame that reloads (its document changed) has a new page with no port: drop the old one and offer again.
  const onLoad = () => {
    port?.close();
    port = null;
    waiting.clear();
    waitingCaret.clear();
    tries = 0;
    offer();
  };
  frame.addEventListener('load', onLoad);
  offer();

  const send = (message: HostMessage): boolean => {
    if (!port || !checkHostMessage(message)) return false;
    port.postMessage(message);
    return true;
  };

  return {
    hitTest(x, y) {
      if (!port) return Promise.resolve(null);
      const current = ++seq;
      if (!send({ v: 1, type: 'point', seq: current, x, y })) return Promise.resolve(null);
      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          waiting.delete(current);
          resolve(null);
        }, answerMs);
        waiting.set(current, (id) => {
          clearTimeout(timeout);
          resolve(id);
        });
      });
    },
    caretAt(id, x, y) {
      if (!port) return Promise.resolve(null);
      const current = ++seq;
      if (!send({ v: 1, type: 'caret', seq: current, id, x, y })) return Promise.resolve(null);
      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          waitingCaret.delete(current);
          resolve(null);
        }, answerMs);
        waitingCaret.set(current, (offset) => {
          clearTimeout(timeout);
          resolve(offset);
        });
      });
    },
    send,
    get ready() {
      return port !== null;
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      frame.removeEventListener('load', onLoad);
      port?.close();
      port = null;
      waiting.clear();
    },
  };
}
