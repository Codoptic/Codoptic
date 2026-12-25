/**
 * Runs a script the model wrote, in a JavaScript engine of its own (QuickJS compiled to WebAssembly). The engine has no
 * file, network, process or timer access: `tools.<name>(args)` is its only way out, and each such call is handed to
 * `call`, which puts it through the same gates as a call the model makes directly.
 *
 * Node's own `vm` module is documented as not being a security boundary, and the script comes from a model that has read
 * files and pages other people wrote, so it is not used here.
 */
export interface ScriptCallResult {
  ok: boolean;
  content: string;
}

export interface ScriptOptions {
  code: string;
  /** Runs one tool call. A thrown AbortError ends the script; any other failure is reported as `ok: false`. */
  call: (name: string, args: Record<string, unknown>) => Promise<ScriptCallResult>;
  /** Whether a call changes something. Such a call runs alone, after every call asked for before it. */
  isMutating: (name: string) => boolean;
  signal?: AbortSignal;
  maxCalls?: number;
  /** Milliseconds the script itself may compute for in all. Time spent waiting for tools does not count. */
  maxBusyMs?: number;
}

export interface ScriptOutcome {
  /** What the script returned, as text; undefined when it returned nothing. */
  value?: string;
  logs: string;
  error?: string;
  calls: number;
}

export const MAX_SCRIPT_CALLS = 100;
const MAX_BUSY_MS = 10_000;
const MEMORY_BYTES = 128 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;
const MAX_LOG_CHARS = 200_000;
const MAX_PARALLEL_CALLS = 8;

/** Runs in the engine before the script. `raw` turns a read_file result back into the file's own text. */
const PRELUDE = `
globalThis.tools = new Proxy(Object.create(null), {
  get(_, name) {
    if (typeof name !== 'string' || name === 'then') return undefined;
    return (args) => __call(name, JSON.stringify(args === undefined ? {} : args)).then((text) => {
      const result = JSON.parse(text);
      if (!result.ok) throw new Error(name + ': ' + result.content);
      return result.content;
    });
  },
});
globalThis.raw = (text) => String(text).split('\\n').filter((line) => /^\\d+\\t/.test(line)).map((line) => line.replace(/^\\d+\\t/, '')).join('\\n');
const __show = (value) => typeof value === 'string' ? value : value instanceof Error ? String(value.stack || value.message) : JSON.stringify(value, null, 2) ?? String(value);
globalThis.__show = __show;
globalThis.console = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, (...items) => __log(items.map(__show).join(' '))]));
`;

export async function runScript(options: ScriptOptions): Promise<ScriptOutcome> {
  const [{ newQuickJSAsyncWASMModuleFromVariant }, variant] = await Promise.all([
    import('quickjs-emscripten-core'),
    import('@jitl/quickjs-wasmfile-release-asyncify'),
  ]);
  // An engine per script: nothing one script leaves behind reaches the next, and the whole instance is dropped at the end
  // rather than taken apart, which QuickJS refuses while promises are still open.
  const engine = await newQuickJSAsyncWASMModuleFromVariant(variant.default as Parameters<typeof newQuickJSAsyncWASMModuleFromVariant>[0]);
  const vm = engine.newContext();
  const maxCalls = options.maxCalls ?? MAX_SCRIPT_CALLS;
  const maxBusy = options.maxBusyMs ?? MAX_BUSY_MS;
  let busy = 0;
  let burstStart = Date.now();
  let outOfTime = false;
  vm.runtime.setMemoryLimit(MEMORY_BYTES);
  vm.runtime.setMaxStackSize(STACK_BYTES);
  const compute = <T>(work: () => T): T => {
    burstStart = Date.now();
    try {
      return work();
    } finally {
      busy += Date.now() - burstStart;
    }
  };

  let logs = '';
  let calls = 0;
  let inFlight = 0;
  let fatal: unknown;
  let wake: () => void = () => undefined;
  // Reads may overlap; a change waits for everything asked for before it, and what is asked for after it waits for the change.
  let lastChange: Promise<unknown> = Promise.resolve();
  let sinceChange: Array<Promise<unknown>> = [];
  let running = 0;
  const queue: Array<() => void> = [];
  const slot = async () => {
    if (running >= MAX_PARALLEL_CALLS) await new Promise<void>((resolve) => queue.push(resolve));
    running += 1;
  };
  const free = () => {
    running -= 1;
    queue.shift()?.();
  };

  const perform = async (name: string, argsText: string): Promise<ScriptCallResult> => {
    if (calls >= maxCalls) return { ok: false, content: `a script may make at most ${maxCalls} tool calls` };
    calls += 1;
    const args = JSON.parse(argsText) as unknown;
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, content: 'pass one object with the tool\'s named arguments' };
    const change = options.isMutating(name);
    const before = change ? Promise.all([lastChange, ...sinceChange]) : lastChange;
    const work = (async () => {
      await before;
      await slot();
      try {
        if (fatal || options.signal?.aborted) return { ok: false, content: 'the run was stopped' };
        return await options.call(name, args as Record<string, unknown>);
      } finally {
        free();
      }
    })();
    const settled = work.catch(() => undefined);
    if (change) {
      lastChange = settled;
      sinceChange = [];
    } else sinceChange.push(settled);
    return work;
  };

  vm.newFunction('__log', (text) => {
    if (logs.length < MAX_LOG_CHARS) logs += `${vm.getString(text)}\n`;
  }).consume((fn) => vm.setProp(vm.global, '__log', fn));
  vm.newFunction('__call', (nameHandle, argsHandle) => {
    const name = vm.getString(nameHandle);
    const argsText = vm.getString(argsHandle);
    const deferred = vm.newPromise();
    inFlight += 1;
    void perform(name, argsText)
      .catch((error: unknown) => {
        if ((error as { name?: string })?.name === 'AbortError') fatal = error;
        return { ok: false, content: error instanceof Error ? error.message : String(error) };
      })
      .then((result) => {
        vm.newString(JSON.stringify(result)).consume((text) => deferred.resolve(text));
        inFlight -= 1;
        wake();
      });
    return deferred.handle;
  }).consume((fn) => vm.setProp(vm.global, '__call', fn));
  vm.unwrapResult(vm.evalCode(PRELUDE, 'prelude.js')).dispose();
  vm.runtime.setInterruptHandler(() => {
    if (options.signal?.aborted) return true;
    outOfTime = busy + (Date.now() - burstStart) > maxBusy;
    return outOfTime;
  });

  const stopped = () => {
    if (fatal) throw fatal;
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  };
  const failure = (dumped: unknown): string => {
    if (outOfTime) return `the script computed for more than ${maxBusy / 1000} s and was stopped`;
    if (dumped && typeof dumped === 'object' && 'message' in dumped) {
      const { name, message, stack } = dumped as { name?: string; message?: string; stack?: string };
      const line = stack?.match(/script\.js:(\d+)/)?.[1];
      return `${name ?? 'Error'}: ${message ?? ''}${line ? ` (line ${line})` : ''}`;
    }
    return String(dumped);
  };

  const onAbort = () => wake();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    stopped();
    // The wrapper opens on the script's own first line, so the line numbers in an error are the script's.
    const started = compute(() => vm.evalCode(`(async () => {${options.code}\n})().then((value) => value === undefined ? undefined : __show(value))`, 'script.js'));
    stopped();
    if (started.error) return { logs, calls, error: failure(vm.dump(started.error)) };
    const promise = started.value;
    for (;;) {
      const jobs = compute(() => vm.runtime.executePendingJobs());
      stopped();
      if (jobs.error) return { logs, calls, error: failure(vm.dump(jobs.error)) };
      const state = vm.getPromiseState(promise);
      if (state.type === 'fulfilled') return { logs, calls, value: vm.typeof(state.value) === 'undefined' ? undefined : vm.getString(state.value) };
      if (state.type === 'rejected') return { logs, calls, error: failure(vm.dump(state.error)) };
      if (inFlight === 0) return { logs, calls, error: 'the script is waiting for a promise that nothing will settle' };
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      stopped();
    }
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
