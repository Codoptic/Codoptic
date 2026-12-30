export type SendResult = 'ok' | 'stale' | 'offline';

/**
 * Sends queued changes one after another. A change the network did not take stays at the front with the rest; a refused one
 * stops the run and stays for the person to see. Sent changes leave the queue.
 */
export async function drainQueue<T>(queue: T[], send: (item: T) => Promise<SendResult>): Promise<'idle' | SendResult> {
  while (queue.length > 0) {
    const result = await send(queue[0] as T);
    if (result !== 'ok') return result;
    queue.shift();
  }
  return 'idle';
}
