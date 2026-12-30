#!/usr/bin/env node
// A scripted stand-in for the model endpoint of the browser checks. It is OpenAI-compatible (chat completions, streamed or not,
// and the model list), and each chat request takes the next answer from a queue, in order:
//   { "text": "..." }                     the answer, streamed in small chunks
//   { "tool": "name", "args": {...} }     one tool call, with its arguments
//   { "status": 429, "retryAfter": 3 }    a refusal for a limit, with a Retry-After wait in seconds
//   { "pause": true, ... }                holds the answer until POST /__release
//   { "delayMs": 500, ... }               waits before answering
//   { "match": "text", ... }              only for a request whose messages contain the text; the first step that fits is taken
//   { "match": ["a", "b"], ... }          a list: every text in it must be there
// When the queue is empty the request is still answered (so a run never hangs) and counted as missed.
// Control, on the same address: GET /__status, POST /__queue (an array of answers), POST /__release.
// It never reaches a real provider and holds no keys. Run it as: node scripts/e2e/scripted-model.mjs --port 3247 [--script answers.json]
import { appendFileSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (res, status, value, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(value));
};

/** The text of the last message from the person, for the log. */
function lastUserText(messages) {
  const user = [...(Array.isArray(messages) ? messages : [])].reverse().find((message) => message?.role === 'user');
  const content = user?.content;
  return typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part?.text ?? '').join(' ') : '';
}

const USAGE = { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 };

function answerText(res, stream, text, id) {
  if (!stream) {
    json(res, 200, { id, object: 'chat.completion', model: 'fr-code', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: USAGE });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const frame = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
  const chunks = text.match(/[\s\S]{1,24}/g) ?? [''];
  chunks.forEach((piece, index) => frame({ id, object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: index === 0 ? { role: 'assistant', content: piece } : { content: piece }, finish_reason: null }] }));
  frame({ id, object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: USAGE });
  res.end('data: [DONE]\n\n');
}

function answerTool(res, stream, step, id) {
  const args = JSON.stringify(step.args ?? {});
  const call = { id: `call_${id}`, type: 'function', function: { name: step.tool, arguments: args } };
  if (!stream) {
    json(res, 200, { id, object: 'chat.completion', model: 'fr-code', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }], usage: USAGE });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const frame = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
  frame({ id, object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: call.id, type: 'function', function: { name: step.tool, arguments: '' } }] }, finish_reason: null }] });
  frame({ id, object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] }, finish_reason: null }] });
  frame({ id, object: 'chat.completion.chunk', model: 'fr-code', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: USAGE });
  res.end('data: [DONE]\n\n');
}

/**
 * Starts the scripted endpoint. `port: 0` takes a free port. Returns its url, the queue and log, and `close()`.
 * @param {{ port?: number, host?: string, steps?: object[], dump?: string }} [options] dump: a file that gets each chat request as one JSON line
 */
export function startScriptedModel({ port = 3247, host = '127.0.0.1', steps = [], dump } = {}) {
  const queue = [...steps];
  const held = [];
  const state = { served: 0, missed: 0, requests: [] };
  let counter = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const url = req.url ?? '';
      if (req.method === 'GET' && url.startsWith('/v1/models')) return json(res, 200, { object: 'list', data: [{ id: 'fr-code', object: 'model' }] });
      if (req.method === 'GET' && url === '/__status') return json(res, 200, { queued: queue.length, served: state.served, missed: state.missed, paused: held.length, requests: state.requests });
      if (req.method === 'POST' && url === '/__queue') {
        let added;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '[]');
          added = Array.isArray(parsed) ? parsed : parsed.steps;
        } catch {
          return json(res, 400, { error: 'The queue must be a JSON list of answers.' });
        }
        if (!Array.isArray(added)) return json(res, 400, { error: 'The queue must be a JSON list of answers.' });
        queue.push(...added);
        return json(res, 200, { queued: queue.length });
      }
      if (req.method === 'POST' && url === '/__release') {
        const wakes = held.splice(0);
        wakes.forEach((wake) => wake());
        return json(res, 200, { released: wakes.length });
      }
      if (req.method === 'POST' && url.includes('/chat/completions')) {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // A body that is not JSON is answered as a non-streamed request with no step.
        }
        const stream = body.stream === true;
        counter += 1;
        const id = `scripted-${counter}`;
        state.requests.push({ n: counter, at: Date.now(), lastUser: lastUserText(body.messages).slice(0, 200), stream });
        if (dump) appendFileSync(dump, `${JSON.stringify({ n: counter, messages: body.messages ?? [] })}\n`);
        const haystack = JSON.stringify(body.messages ?? []);
        const fits = (item) => !item.match || (Array.isArray(item.match) ? item.match.every((text) => haystack.includes(text)) : haystack.includes(item.match));
        const at = queue.findIndex(fits);
        const step = at < 0 ? undefined : queue.splice(at, 1)[0];
        if (!step) {
          state.missed += 1;
          return answerText(res, stream, 'SCRIPT-EMPTY: no scripted answer left.', id);
        }
        state.served += 1;
        if (step.delayMs) await sleep(step.delayMs);
        if (step.status) {
          const headers = step.retryAfter !== undefined ? { 'retry-after': String(step.retryAfter) } : {};
          return json(res, step.status, { error: { message: step.message ?? 'Rate limit reached. Try again later.', type: step.status === 429 ? 'rate_limit_error' : 'error' } }, headers);
        }
        if (step.pause) await new Promise((resolve) => held.push(resolve));
        if (step.tool) return answerTool(res, stream, step, id);
        return answerText(res, stream, step.text ?? '', id);
      }
      json(res, 404, { error: { message: `scripted model: no route for ${req.method} ${url}` } });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const url = `http://${host}:${address.port}`;
      resolve({
        url,
        port: address.port,
        queue: (added) => queue.push(...added),
        release: () => held.splice(0).forEach((wake) => wake()),
        close: () => new Promise((done) => {
          held.splice(0).forEach((wake) => wake());
          server.close(() => done());
        }),
      });
    });
  });
}

// Run from the command line: the answers may come from a JSON file, --dump writes every request to a file, and the server stops on Ctrl-C or SIGTERM.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback);
  const scriptFile = value('--script', null);
  const steps = scriptFile ? JSON.parse(readFileSync(scriptFile, 'utf8')) : [];
  const model = await startScriptedModel({ port: Number(value('--port', 3247)), steps, dump: value('--dump', undefined) });
  console.log(`Scripted model on ${model.url}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void model.close().then(() => process.exit(0)));
}
