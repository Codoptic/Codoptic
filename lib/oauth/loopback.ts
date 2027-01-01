/**
 * The loopback listener for a desktop sign-in: one callback on 127.0.0.1, checked against the state value, then closed. Shared by
 * Google (lib/google/signIn.ts) and Microsoft 365 (lib/microsoft/signIn.ts). Each caller says which error class a failure raises.
 */
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type CallbackFailureCode = 'state' | 'denied' | 'timeout';
export type FailureMaker = (code: CallbackFailureCode, message: string) => Error;

/**
 * The words kept for a failed sign-in: the error's own sentence when it is one of Codoptic's (it carries a code), otherwise the
 * fallback. Microsoft's or Google's own text never reaches the card this way.
 */
export function failureWords(error: unknown, fallback: string): string {
  return error instanceof Error && typeof (error as { code?: unknown }).code === 'string' && error.message ? error.message : fallback;
}

/** A PKCE pair and a state value, as an S256 public-client sign-in needs them. */
export function newPkce(): { verifier: string; challenge: string; state: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  return { verifier, challenge, state };
}

/**
 * Waits for the one callback on 127.0.0.1. Wrong state is refused and ends the attempt; the code is never spent without it.
 * `redirectFor` gives the address sent to the sign-in page for the port the listener got (Google: 127.0.0.1; Microsoft: localhost).
 */
export function listenForCallback(
  state: string,
  ttlMs: number,
  fail: FailureMaker,
  redirectFor: (port: number) => string = (port) => `http://127.0.0.1:${port}/`,
): Promise<{ redirect: string; code: Promise<string>; cancel: () => void; answer: (ok: boolean, words: string) => void }> {
  return new Promise((resolveListen, rejectListen) => {
    // The reply to the browser for a received code waits for the caller: the tab says "connected" only once the exchange worked.
    let waiting: http.ServerResponse | undefined;
    let resolveCode!: (code: string) => void;
    let rejectCode!: (error: Error) => void;
    const code = new Promise<string>((resolve, reject) => {
      resolveCode = resolve;
      rejectCode = reject;
    });
    code.catch(() => undefined);
    let closed = false;
    const server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/') {
        response.writeHead(404).end();
        return;
      }
      // Closes once this response is sent, so the one request gets its answer before the socket goes.
      response.once('finish', close);
      const got = url.searchParams.get('state') ?? '';
      const matches = got.length === state.length && timingSafeEqual(Buffer.from(got), Buffer.from(state));
      if (!matches) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('The sign-in response does not match. Start Connect again in Codoptic.');
        rejectCode(fail('state', 'The sign-in response did not match the request. Start Connect again.'));
        return;
      }
      if (url.searchParams.get('error')) {
        response.writeHead(200, { 'content-type': 'text/plain' }).end('The sign-in was not granted. You can close this tab.');
        rejectCode(fail('denied', 'The sign-in was not granted.'));
        return;
      }
      const received = url.searchParams.get('code');
      if (!received) {
        response.writeHead(400, { 'content-type': 'text/plain' }).end('The sign-in response is incomplete.');
        rejectCode(fail('state', 'The sign-in response was incomplete. Start Connect again.'));
        return;
      }
      waiting = response;
      resolveCode(received);
    });
    const timer = setTimeout(() => {
      rejectCode(fail('timeout', 'Sign-in timed out. Start Connect again.'));
      close();
      server.closeAllConnections?.();
    }, ttlMs);
    timer.unref();
    // Stops accepting. The answer already being sent is left to finish.
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      server.close();
    }
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      const answer = (ok: boolean, words: string) => {
        const pending = waiting;
        waiting = undefined;
        if (pending && !pending.writableEnded) pending.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8' }).end(words);
      };
      resolveListen({ redirect: redirectFor(port), code, cancel: () => { rejectCode(fail('timeout', 'Sign-in was cancelled.')); close(); }, answer });
    });
  });
}
