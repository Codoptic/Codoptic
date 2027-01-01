import type http from 'node:http';
import type net from 'node:net';

/** Connections the gateway keeps open at once. Above this, the oldest idle one is closed to make room. */
export const CONNECTIONS_MAX = 200;
/** A connection that has sent nothing, and has no request in progress, for this long is closed. */
export const IDLE_CONNECTION_MS = 10_000;

interface Tracked {
  socket: net.Socket;
  /** When the connection last sent bytes or finished a request. */
  since: number;
  /** Requests on this connection that have not finished yet. A busy connection is never closed as idle. */
  busy: number;
}

/**
 * Keeps idle connections from shutting the phone out. A flood that opens connections and sends nothing fills the limit; the
 * oldest idle connection is then closed for each new one, so a paired phone always gets in. A connection with a request in
 * progress (a live stream, a long read) is never closed here. Nothing is left to the OS limit, which would refuse the phone.
 */
export function limitConnections(server: http.Server, options: { max?: number; idleMs?: number; now?: () => number } = {}) {
  const max = options.max ?? CONNECTIONS_MAX;
  const idleMs = options.idleMs ?? IDLE_CONNECTION_MS;
  const now = options.now ?? Date.now;
  const tracked = new Map<net.Socket, Tracked>();

  const drop = (entry: Tracked): void => {
    tracked.delete(entry.socket);
    entry.socket.destroy();
  };

  const oldestIdle = (): Tracked | undefined => {
    let oldest: Tracked | undefined;
    for (const entry of tracked.values()) {
      if (entry.busy === 0 && (!oldest || entry.since < oldest.since)) oldest = entry;
    }
    return oldest;
  };

  server.on('connection', (socket: net.Socket) => {
    if (tracked.size >= max) {
      const idle = oldestIdle();
      // Nothing is idle: this connection is the one refused, and nothing already open is touched.
      if (!idle) return void socket.destroy();
      drop(idle);
    }
    const entry: Tracked = { socket, since: now(), busy: 0 };
    tracked.set(socket, entry);
    socket.on('data', () => {
      entry.since = now();
    });
    socket.on('close', () => {
      tracked.delete(socket);
    });
  });

  server.on('request', (req: http.IncomingMessage, res: http.ServerResponse) => {
    const entry = tracked.get(req.socket);
    if (!entry) return;
    entry.busy += 1;
    entry.since = now();
    res.once('close', () => {
      entry.busy -= 1;
      entry.since = now();
    });
  });

  /** Closes every connection that has been idle too long. Called by the timer, and by tests. */
  const sweep = (): number => {
    let closed = 0;
    for (const entry of [...tracked.values()]) {
      if (entry.busy === 0 && now() - entry.since >= idleMs) {
        drop(entry);
        closed += 1;
      }
    }
    return closed;
  };

  const timer = setInterval(sweep, 1000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  return { sweep, size: () => tracked.size };
}
