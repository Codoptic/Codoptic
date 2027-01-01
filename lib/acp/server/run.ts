/**
 * `codoptic acp`: connects the editor server to its standard input and output. Nothing else may be written to standard
 * output; a message that cannot be read gets a protocol error, not a crash. When the editor closes its input, every run it
 * started is stopped before this returns.
 */
import { LineReader } from '../framing';
import { AcpServer } from './server';
import { httpBackend, type TurnCreds } from './backend';

export interface AcpRunDeps {
  baseUrl: string;
  fetch: typeof fetch;
  headers: () => Record<string, string>;
  creds: () => Promise<TurnCreds>;
  redact: (value: string) => string;
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
}

export function runAcpServer(deps: AcpRunDeps): Promise<number> {
  const server = new AcpServer({
    backend: httpBackend({ baseUrl: deps.baseUrl, fetch: deps.fetch, headers: deps.headers, creds: deps.creds }),
    write: (line) => void deps.stdout.write(line),
    redact: deps.redact,
  });
  const reader = new LineReader();
  // A closed pipe on the way out is the editor going away; the input's end is what ends this.
  deps.stdout.on('error', () => undefined);
  return new Promise<number>((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      void server.close().then(() => resolve(0), () => resolve(0));
    };
    deps.stdin.setEncoding?.('utf8');
    deps.stdin.on('data', (chunk: string) => {
      for (const item of reader.push(chunk)) server.receive(item);
    });
    deps.stdin.on('end', finish);
    deps.stdin.on('close', finish);
    deps.stdin.on('error', finish);
  });
}
