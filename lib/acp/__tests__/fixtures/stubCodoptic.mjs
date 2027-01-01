// A stand-in for the running Codoptic server, for the editor tests. It answers the routes the editor server uses and
// plays a short script chosen by the words of the prompt. It is not the app: no model is called and no file is changed.
//
//   HELLO   text, then the run ends
//   WRITE   asks for an approval, then ends with what was decided
//   SLOW    streams text and keeps going until it is cancelled
//   ECHO    repeats the prompt as text (used to check what the agent was sent)
//
// A folder with a run in it refuses a second run there with 409, as the real server holds a folder for one run.
import http from 'node:http';
import { randomBytes } from 'node:crypto';

export function startStub({ token }) {
  const log = [];
  const busy = new Map(); // folder -> runId
  const runs = new Map(); // runId -> { folder, stop(), finish() }
  const parked = new Map(); // toolCallId -> resolve(decision)
  let count = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub.invalid');
    const auth = req.headers.authorization ?? '';
    if (auth !== `Bearer ${token}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    const body = await readBody(req);
    if (req.method === 'GET' && url.pathname === '/api/code-space/runs/active') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ runs: [] }));
    }
    if (req.method === 'GET' && url.pathname === '/__log') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(log));
    }
    if (req.method === 'POST' && url.pathname === '/api/code-space/agent') {
      return startRun(JSON.parse(body || '{}'), res);
    }
    const tool = /^\/api\/code-space\/tool-calls\/([^/]+)\/(approve|reject)$/.exec(url.pathname);
    if (req.method === 'POST' && tool) {
      const [, toolCallId, verb] = tool;
      log.push({ kind: verb, toolCallId, body: JSON.parse(body || '{}') });
      const waiting = parked.get(toolCallId);
      if (!waiting) {
        res.writeHead(404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'That approval is not waiting.' }));
      }
      parked.delete(toolCallId);
      waiting(verb);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    const cancel = /^\/api\/code-space\/runs\/([^/]+)\/cancel$/.exec(url.pathname);
    if (req.method === 'POST' && cancel) {
      const runId = decodeURIComponent(cancel[1]);
      log.push({ kind: 'cancel', runId });
      const run = runs.get(runId);
      if (run) run.stop();
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ aborted: Boolean(run) }));
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: `not in the stub: ${req.method} ${url.pathname}` }));
  });

  function startRun(payload, res) {
    const folder = String(payload.projectRoot ?? '');
    const prompt = String(payload.messages?.[0]?.content ?? '');
    if (busy.has(folder)) {
      log.push({ kind: 'busy', folder });
      res.writeHead(409, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Another run is using this folder. Wait for it to finish.' }));
    }
    count += 1;
    const runId = `run:${Date.now()}:${count}${randomBytes(2).toString('hex')}`;
    busy.set(folder, runId);
    log.push({ kind: 'start', runId, folder, sessionId: payload.sessionId, prompt });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    let open = true;
    const send = (event) => {
      if (open) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const structured = (type, payloadOut = {}) => send({ type: 'structured_event', event: { type, runId, payload: payloadOut } });
    const end = (why) => {
      if (!open) return;
      open = false;
      busy.delete(folder);
      runs.delete(runId);
      log.push({ kind: 'end', runId, why });
      res.end();
    };
    runs.set(runId, { folder, stop: () => { if (open) { structured('run.cancelled'); end('cancelled'); } } });
    res.on('close', () => { if (open) end('client-gone'); });
    structured('run.created');
    if (prompt.includes('SLOW')) {
      send({ type: 'text_delta', delta: 'working ' });
      // Streams until cancelled, as a long run does.
      const timer = setInterval(() => { if (open) send({ type: 'text_delta', delta: 'more ' }); else clearInterval(timer); }, 50);
      return;
    }
    if (prompt.includes('WRITE')) {
      send({ type: 'tool_start', toolCallId: 'call-1', tool: 'write_file', input: { path: 'notes.txt' } });
      structured('tool.approval.required', { toolCallId: 'call-1', tool: 'write_file', reason: 'Writes notes.txt', input: { path: 'notes.txt' }, everyTime: false });
      parked.set('call-1', (verb) => {
        if (!open) return;
        if (verb === 'approve') {
          send({ type: 'tool_result', toolCallId: 'call-1', tool: 'write_file', output: 'wrote notes.txt' });
          send({ type: 'text_delta', delta: 'Written.' });
        } else {
          send({ type: 'tool_result', toolCallId: 'call-1', tool: 'write_file', error: 'declined' });
          send({ type: 'text_delta', delta: 'Not written.' });
        }
        structured('run.completed', { filesChanged: verb === 'approve' ? ['notes.txt'] : [] });
        end('finished');
      });
      return;
    }
    if (prompt.includes('ECHO')) send({ type: 'text_delta', delta: prompt.slice(0, 200_000) });
    else send({ type: 'text_delta', delta: 'Hel' }), send({ type: 'text_delta', delta: 'lo' });
    structured('run.completed', { filesChanged: [] });
    end('finished');
  }

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        log,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}
