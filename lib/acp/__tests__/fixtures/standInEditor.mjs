// A stand-in editor: it starts `codoptic acp` as a child process and speaks the Agent Client Protocol to it over the
// child's real standard input and output. It is not Zed and does not use the server's framing code: it cuts lines itself.
//
//   node standInEditor.mjs <scenario> '<json options>'
//
// Options: repoRoot, baseUrl, token, folder, folder2, seed, steps. Prints one JSON report as its last line on stdout.
// Scenarios: basic, approve, reject, cancel, editor-dies, two-sessions, malformed, large, unsaved, no-server, random.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { writeFileSync } from 'node:fs';

const scenario = process.argv[2];
const options = JSON.parse(process.argv[3] ?? '{}');
const { repoRoot, baseUrl, token, folder } = options;

/** A small seeded generator (same algorithm as the framing test), so a random mix can be replayed from its seed. */
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Editor {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.waiting = new Map();
    this.updates = [];
    this.requests = [];
    this.unparsed = [];
    this.messages = [];
    this.listeners = new Set();
    this.permissionPolicy = () => ({ outcome: 'selected', optionId: 'allow_once' });
    this.files = {};
    this.rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.read(chunk));
  }

  read(chunk) {
    this.rest += chunk;
    const lines = this.rest.split('\n');
    this.rest = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.unparsed.push(line.slice(0, 120));
        continue;
      }
      this.messages.push(message);
      this.handle(message);
      for (const listener of [...this.listeners]) listener(message);
    }
  }

  handle(message) {
    if (message.method === 'session/update') {
      this.updates.push(message.params);
      return;
    }
    if (message.method && message.id !== undefined) {
      this.requests.push({ method: message.method, params: message.params });
      let result;
      if (message.method === 'session/request_permission') {
        result = { outcome: this.permissionPolicy(message.params.options, message.params.toolCall) };
      } else if (message.method === 'fs/read_text_file') {
        const content = this.files[message.params.path];
        this.write(content === undefined ? { jsonrpc: '2.0', id: message.id, error: { code: -32002, message: 'no such file in the editor' } } : { jsonrpc: '2.0', id: message.id, result: { content } });
        return;
      } else result = {};
      this.write({ jsonrpc: '2.0', id: message.id, result });
      return;
    }
    if (message.id !== undefined && message.id !== null) {
      const slot = this.waiting.get(message.id);
      if (slot) {
        this.waiting.delete(message.id);
        slot.resolve(message);
      }
    }
  }

  write(value) {
    this.child.stdin.write(`${JSON.stringify(value)}\n`);
  }

  /** Sends a request; resolves with the whole response message (result or error). */
  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, { resolve });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: '2.0', method, params });
  }

  /** Resolves when `test` is true for some message that has arrived, or the text of updates. Event-driven, not timed. */
  until(test, ms = 15_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(check);
        reject(new Error(`timed out waiting (${ms} ms)`));
      }, ms);
      const check = () => {
        if (!test()) return;
        clearTimeout(timer);
        this.listeners.delete(check);
        resolve();
      };
      this.listeners.add(check);
      check();
    });
  }

  updateText(sessionId) {
    return this.updates.filter((u) => u.sessionId === sessionId && u.update?.sessionUpdate === 'agent_message_chunk').map((u) => u.update.content?.text ?? '').join('');
  }
}

function startAgent(env) {
  const require = createRequire(path.join(repoRoot, 'package.json'));
  const tsx = require.resolve('tsx');
  return spawn(process.execPath, ['--import', tsx, path.join(repoRoot, 'scripts', 'codoptic.ts'), 'acp'], {
    cwd: folder,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      TSX_TSCONFIG_PATH: path.join(repoRoot, 'tsconfig.json'),
      CODOPTIC_URL: env.baseUrl,
      CODOPTIC_API_TOKEN: token,
      CODOPTIC_APP_ROOT: repoRoot,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

const PROTOCOL = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'stand-in', version: '1' } };

async function newSession(editor, cwd) {
  const response = await editor.call('session/new', { cwd, mcpServers: [] });
  return response.result?.sessionId ?? null;
}

const text = (value) => ({ type: 'text', text: value });

const scenarios = {
  async basic(editor, report) {
    report.init = (await editor.call('initialize', PROTOCOL)).result;
    const sessionId = await newSession(editor, folder);
    report.session = Boolean(sessionId);
    const done = await editor.call('session/prompt', { sessionId, prompt: [text('say hello')] });
    report.stop = done.result?.stopReason ?? done.error?.message ?? 'no answer';
    report.text = editor.updateText(sessionId);
  },

  async approve(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const sessionId = await newSession(editor, folder);
    editor.permissionPolicy = (options) => ({ outcome: 'selected', optionId: options.find((o) => o.kind === 'allow_once').optionId });
    const done = await editor.call('session/prompt', { sessionId, prompt: [text(options.writePrompt ?? 'WRITE the notes')] });
    report.stop = done.result?.stopReason ?? done.error?.message;
    report.text = editor.updateText(sessionId);
    report.permissionAsked = editor.requests.filter((r) => r.method === 'session/request_permission').length;
  },

  async reject(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const sessionId = await newSession(editor, folder);
    editor.permissionPolicy = (options) => ({ outcome: 'selected', optionId: options.find((o) => o.kind === 'reject_once').optionId });
    const done = await editor.call('session/prompt', { sessionId, prompt: [text(options.writePrompt ?? 'WRITE the notes')] });
    report.stop = done.result?.stopReason ?? done.error?.message;
    report.text = editor.updateText(sessionId);
  },

  async cancel(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const sessionId = await newSession(editor, folder);
    const pending = editor.call('session/prompt', { sessionId, prompt: [text(options.slowPrompt ?? 'SLOW task')] });
    // Any streamed text counts as started: a real model does not always say the word it was told to.
    await editor.until(() => editor.updateText(sessionId).length > 0);
    const started = Date.now();
    editor.notify('session/cancel', { sessionId });
    const done = await pending;
    report.stop = done.result?.stopReason ?? done.error?.message;
    report.cancelMs = Date.now() - started;
  },

  async 'editor-dies'(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const sessionId = await newSession(editor, folder);
    void editor.call('session/prompt', { sessionId, prompt: [text('SLOW task')] });
    await editor.until(() => editor.updateText(sessionId).includes('working'));
    const exited = new Promise((resolve) => editor.child.once('exit', (code) => resolve(code)));
    editor.child.stdin.end();
    report.exitCode = await exited;
  },

  async 'two-sessions'(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const first = await newSession(editor, folder);
    const second = await newSession(editor, folder);
    const running = editor.call('session/prompt', { sessionId: first, prompt: [text(options.slowPrompt ?? 'SLOW one')] });
    await editor.until(() => editor.updateText(first).length > 0);
    const refused = await editor.call('session/prompt', { sessionId: second, prompt: [text('say hello')] });
    report.secondError = refused.error?.code ?? null;
    editor.notify('session/cancel', { sessionId: first });
    report.firstStop = (await running).result?.stopReason ?? null;
    // Two folders at once: both finish.
    const a = editor.call('session/prompt', { sessionId: await newSession(editor, folder), prompt: [text('say hello')] });
    const b = editor.call('session/prompt', { sessionId: await newSession(editor, options.folder2), prompt: [text('say hello')] });
    report.parallel = [(await a).result?.stopReason ?? null, (await b).result?.stopReason ?? null];
  },

  async malformed(editor, report) {
    editor.child.stdin.write('not json at all\n');
    editor.child.stdin.write('[1,2]\n');
    editor.child.stdin.write('{"id":7}\n');
    await editor.until(() => editor.messages.some((m) => m.id === 7));
    report.errors = editor.messages.filter((m) => m.error).map((m) => m.error.code);
    report.ids = editor.messages.filter((m) => m.error).map((m) => m.id);
    const init = await editor.call('initialize', PROTOCOL);
    report.initAfter = init.result?.protocolVersion ?? init.error?.message ?? null;
  },

  async large(editor, report) {
    editor.child.stdin.write(`{"jsonrpc":"2.0","id":5,"method":"initialize","params":{"pad":"${'a'.repeat(17_000_000)}"}}\n`);
    await editor.until(() => editor.messages.some((m) => m.error && m.error.code === -32600 && m.id === null));
    report.tooLarge = true;
    report.initAfter = (await editor.call('initialize', PROTOCOL)).result?.protocolVersion ?? null;
    const sessionId = await newSession(editor, folder);
    const done = await editor.call('session/prompt', { sessionId, prompt: [text(`ECHO ${'x'.repeat(2_000_000)}`)] });
    report.bigStop = done.result?.stopReason ?? done.error?.message ?? null;
    report.bigText = editor.updateText(sessionId).length;
  },

  async unsaved(editor, report) {
    await editor.call('initialize', { ...PROTOCOL, clientCapabilities: { fs: { readTextFile: true, writeTextFile: false } } });
    const sessionId = await newSession(editor, folder);
    const file = path.join(folder, 'draft.txt');
    // The disk copy is the saved text; the editor holds one more line that is not saved yet.
    writeFileSync(file, 'saved line\n');
    editor.files[file] = 'saved line\nUNSAVED LINE 42\n';
    const done = await editor.call('session/prompt', { sessionId, prompt: [text('ECHO read it back'), { type: 'resource_link', uri: `file://${file}`, name: 'draft.txt' }] });
    report.stop = done.result?.stopReason ?? done.error?.message ?? null;
    report.text = editor.updateText(sessionId);
    report.readAsked = editor.requests.some((r) => r.method === 'fs/read_text_file' && r.params.path === file);
  },

  async 'no-server'(editor, report) {
    await editor.call('initialize', PROTOCOL);
    const started = Date.now();
    const response = await editor.call('session/new', { cwd: folder, mcpServers: [] });
    report.code = response.error?.code ?? null;
    report.message = response.error?.message ?? '';
    report.ms = Date.now() - started;
  },

  async random(editor, report) {
    const random = rng(Number(options.seed) || 1);
    await editor.call('initialize', PROTOCOL);
    const sessions = [await newSession(editor, folder), await newSession(editor, folder)];
    const requestIds = new Set();
    const answered = new Map();
    let sent = 0;
    const steps = Number(options.steps) || 10;
    const kinds = ['hello', 'write-allow', 'write-reject', 'write-cancel', 'slow', 'malformed'];
    for (let step = 0; step < steps; step += 1) {
      const kind = kinds[Math.floor(random() * kinds.length)];
      const sessionId = sessions[Math.floor(random() * sessions.length)];
      if (kind === 'malformed') {
        editor.child.stdin.write(random() < 0.5 ? 'garbage\n' : '{"id":"x"}\n');
        continue;
      }
      const prompt = kind === 'hello' ? 'say hello' : kind === 'slow' ? 'SLOW task' : 'WRITE the notes';
      if (kind === 'write-allow') editor.permissionPolicy = (options) => ({ outcome: 'selected', optionId: options.find((o) => o.kind === 'allow_once').optionId });
      else if (kind === 'write-reject') editor.permissionPolicy = (options) => ({ outcome: 'selected', optionId: options.find((o) => o.kind === 'reject_once').optionId });
      else if (kind === 'write-cancel') editor.permissionPolicy = () => ({ outcome: 'cancelled' });
      const id = editor.nextId;
      requestIds.add(id);
      sent += 1;
      const pending = editor.call('session/prompt', { sessionId, prompt: [text(prompt)] }).then((response) => answered.set(response.id, (answered.get(response.id) ?? 0) + 1));
      if (kind === 'slow') {
        await editor.until(() => editor.updateText(sessionId).includes('working'));
        editor.notify('session/cancel', { sessionId });
      }
      // A prompt that is not cancelled is awaited before the next one in this session, so a session never holds two prompts.
      await pending;
    }
    report.sent = sent;
    report.answered = [...answered.values()].filter((count) => count === 1).length;
    report.doubled = [...answered.values()].some((count) => count > 1);
    report.unparsed = editor.unparsed.length;
  },
};

async function main() {
  const child = startAgent(options);
  const errors = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => errors.push(chunk));
  const editor = new Editor(child);
  const report = { scenario };
  try {
    if (!scenarios[scenario]) throw new Error(`no scenario ${scenario}`);
    if (scenario === 'editor-dies') {
      await scenarios[scenario](editor, report);
    } else {
      await scenarios[scenario](editor, report);
      // Every scenario that keeps the agent open ends it by closing its input, as an editor does when it quits.
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
        child.stdin.end();
        report.exitCode = await exited;
      }
    }
    report.unparsed = editor.unparsed.length;
    report.unparsedSample = editor.unparsed.slice(0, 3);
  } catch (error) {
    report.failed = error instanceof Error ? error.message : String(error);
    child.kill('SIGKILL');
  }
  report.trace = editor.messages.slice(-8).map((m) => ({ id: m.id ?? null, method: m.method ?? null, error: m.error ? String(m.error.message).slice(0, 160) : undefined }));
  report.stderr = errors.join('').slice(-1500);
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exit(0);
}

main();
