/**
 * Browser smoke test for Code Space on a stub model provider.
 *
 *   npm run build && npm run test:e2e        (or SMOKE_APP_DIR=<a folder with a finished `next build`> npm run test:e2e)
 *
 * It starts an OpenAI-compatible stub that answers every chat request with one fixed sentence, starts the built app with
 * FREE_ROUTER_BASE_URL pointed at the stub, and then does what a person does in Chromium: opens the page, opens a folder, types a
 * task, and waits for the answer to appear in the transcript. The unit tests cover the pieces; this proves they are wired together
 * in the real page (the cookies the proxy hands out, the project open, the run stream, the transcript). It never reaches a real
 * provider, and it stops only the app it started. Exit code 0 means it passed; the reason for a failure is printed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const APP_DIR = process.env.SMOKE_APP_DIR ? path.resolve(process.env.SMOKE_APP_DIR) : REPO_ROOT;
const ANSWER = 'STUB-ANSWER-7F3A: the stub provider received your task.';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

interface Stub {
  port: number;
  requests: number;
  close: () => Promise<void>;
}

/** An OpenAI-compatible endpoint that always answers with ANSWER and never calls a tool. */
async function startStub(): Promise<Stub> {
  const stub = { port: await freePort(), requests: 0 } as Stub;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const url = req.url ?? '';
      if (req.method === 'GET' && url.includes('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'fr-code', object: 'model' }] }));
        return;
      }
      if (req.method === 'POST' && url.includes('/chat/completions')) {
        stub.requests += 1;
        let streaming = false;
        try {
          streaming = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stream?: boolean }).stream === true;
        } catch {
          // A body that is not JSON is answered as a non-streamed request.
        }
        const usage = { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 };
        if (!streaming) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ id: 'stub-1', object: 'chat.completion', model: 'fr-code', choices: [{ index: 0, message: { role: 'assistant', content: ANSWER }, finish_reason: 'stop' }], usage }));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const frame = (value: unknown) => res.write(`data: ${JSON.stringify(value)}\n\n`);
        frame({ id: 'stub-1', object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: { role: 'assistant', content: ANSWER }, finish_reason: null }] });
        frame({ id: 'stub-1', object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage });
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `stub: no route for ${req.method} ${url}` } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(stub.port, '127.0.0.1', resolve));
  stub.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return stub;
}

async function waitForServer(url: string, child: ChildProcess, output: () => string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the app exited with code ${child.exitCode} before it was ready:\n${output()}`);
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`the app did not answer at ${url} within 90 s:\n${output()}`);
}

async function main(): Promise<void> {
  // Under the checkout, not os.tmpdir(): on macOS that is /var/folders, which the path guard blocks by default. `.tmp-*` is git-ignored.
  const work = mkdtempSync(path.join(REPO_ROOT, '.tmp-smoke-'));
  const project = path.join(work, 'smoke-proj');
  mkdirSync(project);
  writeFileSync(path.join(project, 'README.md'), '# smoke\n');
  const stub = await startStub();
  const appPort = await freePort();
  let log = '';
  const app = spawn(path.join(APP_DIR, 'node_modules/.bin/next'), ['start', '-p', String(appPort), '-H', '127.0.0.1'], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      FREE_ROUTER_BASE_URL: `http://127.0.0.1:${stub.port}/v1`,
      FREE_ROUTER_API_KEY: 'stub-key',
      FREE_ROUTER_API_KEY_1: '',
      CODOPTIC_STATE_DIR: path.join(work, 'state'),
      CODOPTIC_API_TOKEN_FILE: path.join(work, 'state', 'api-token'),
      CODOPTIC_TRUST_FILE: path.join(work, 'state', 'trust.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  app.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  const base = `http://127.0.0.1:${appPort}`;
  let browser: Browser | null = null;
  let page: Page | null = null;
  let failure: string | null = null;
  try {
    // SMOKE_CHROMIUM names a Chromium that is already installed; without it Playwright uses its own download (`npx playwright install chromium`).
    browser = await chromium.launch(process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {});
    await waitForServer(`${base}/code-space`, app, () => log.slice(-2000));
    page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    await page.goto(`${base}/code-space`);

    // Open the folder the way a person does: type its path and press Open Path.
    await page.getByPlaceholder('/path/to/repo').fill(project);
    await page.getByRole('button', { name: 'Open Path' }).first().click();
    await page.getByRole('button', { name: /smoke-proj/ }).first().waitFor({ timeout: 15_000 });

    // Type a task and send it.
    const prompt = page.getByRole('textbox', { name: /Plan, Build/ });
    await prompt.fill('What does README.md say?');
    await prompt.press('Enter');

    // The answer streams into the transcript.
    await page.getByText(ANSWER, { exact: false }).first().waitFor({ timeout: 60_000 });
    if (stub.requests < 1) failure = 'the answer appeared but the stub never saw a request';
    if (!failure && problems.length) failure = problems.join('\n');
    if (!failure) console.log(`smoke: passed (${stub.requests} model request${stub.requests === 1 ? '' : 's'} to the stub)`);
  } catch (error) {
    failure = `${error instanceof Error ? error.message : String(error)}\nmodel requests seen by the stub: ${stub.requests}`;
    if (page && process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT }).catch(() => undefined);
  } finally {
    await browser?.close().catch(() => undefined);
    app.kill('SIGTERM');
    await stub.close();
    rmSync(work, { recursive: true, force: true });
  }
  if (failure) {
    console.error(`smoke: FAILED\n${failure}\n--- app output (tail) ---\n${log.slice(-1500)}`);
    process.exit(1);
  }
}

void main();
