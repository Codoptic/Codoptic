// @vitest-environment node
/** The clip runner: the Python source (checked by the compiler and by its pure functions), and the TypeScript that starts one child per clip. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLIP_RUNNER_SOURCE } from '../clipRunnerSource';
import { clipArgs, materialiseClipRunner, parseClipLine, runClipChild, spawnClipChild, type ClipChild, type ClipRun } from '../clipChild';

const HERE = path.resolve(__dirname, '..');
const PY_SOURCE = path.join(HERE, 'clipRunner.py');
let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'clip-runner-'));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs a snippet of Python that imports the runner's pure functions, with no caches written into the repository. */
function py(snippet: string): string {
  return execFileSync('python3', ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(HERE)}); import clipRunner as r\n${snippet}`], {
    env: { ...process.env, PYTHONPYCACHEPREFIX: scratch, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
  }).trim();
}

const RUN: ClipRun = { modelDir: '/models/fast', tokenizerDir: '/models/words', picture: '/pics/still.png', prompt: 'A cat sits by a window. Fixed camera.', out: '/out/clip.mp4', width: 832, height: 480, frames: 101, seed: 7 };

describe('the Python source', () => {
  it('is the same text as the TypeScript copy shipped in the app', () => {
    expect(CLIP_RUNNER_SOURCE).toBe(readFileSync(PY_SOURCE, 'utf8'));
  });

  it('compiles with python3 -m py_compile', () => {
    expect(() => execFileSync('python3', ['-m', 'py_compile', PY_SOURCE], { env: { ...process.env, PYTHONPYCACHEPREFIX: scratch }, stdio: 'pipe' })).not.toThrow();
  });

  it('asks for 4n+1 frames: the shot plus the 4 dropped frames, at most 121', () => {
    expect(py('print(r.frames_for(4), r.frames_for(1), r.frames_for(5.5), r.frames_for(20))')).toBe('101 29 121 121');
    expect(py('print(all(r.frames_for(s) % 4 == 1 and r.frames_for(s) >= 9 for s in [0.5, 1, 2.25, 3, 4, 6, 9, 20]))')).toBe('True');
  });

  it('refuses sizes, lengths and paths that Codoptic does not make', () => {
    const ok = `argparse.Namespace(model_dir=${JSON.stringify(scratch)}, tokenizer_dir=${JSON.stringify(scratch)}, picture=${JSON.stringify(PY_SOURCE)}, prompt='a cat', out='o.mp4', width=832, height=480, frames=101, seed=1)`;
    expect(py(`import argparse\nprint(r.check_args(${ok}))`)).toBe('None');
    expect(py(`import argparse\nprint(r.check_args(argparse.Namespace(**{**vars(${ok}), 'width': 512, 'height': 512})))`)).toContain('size');
    expect(py(`import argparse\nprint(r.check_args(argparse.Namespace(**{**vars(${ok}), 'frames': 100})))`)).toContain('length');
    expect(py(`import argparse\nprint(r.check_args(argparse.Namespace(**{**vars(${ok}), 'model_dir': '/no/such/folder'})))`)).toContain('model');
  });

  it('writes the file only after the colours are matched, and drops nothing but the first frames', () => {
    const still = path.join(scratch, 'still.png');
    writeFileSync(still, 'still');
    const out = path.join(scratch, 'clip.mp4');
    const script = `
import argparse, json, os, sys
calls = []
def fake_load(tokenizer_dir):
    def generate(**kw):
        calls.append(['generate', kw['num_frames'], kw['output_path']])
        open(kw['output_path'], 'wb').write(b'raw')
    return generate
def fake_match(still, clip, dest, size):
    calls.append(['match', os.path.exists(${JSON.stringify(out)})])
    open(dest, 'wb').write(b'matched')
    return 97
r.load_program = fake_load
r.colour_match = fake_match
args = argparse.Namespace(model_dir=${JSON.stringify(scratch)}, tokenizer_dir=${JSON.stringify(scratch)}, picture=${JSON.stringify(still)}, prompt='a cat', out=${JSON.stringify(out)}, width=832, height=480, frames=101, seed=3)
kept = r.make_clip(args)
print(json.dumps({'kept': kept, 'calls': calls, 'out': open(${JSON.stringify(out)}, 'rb').read().decode()}))
`;
    const result = JSON.parse(py(script).split('\n').pop()!);
    expect(result.kept).toBe(97);
    expect(result.calls[0]).toEqual(['generate', 101, expect.stringContaining('raw.mp4')]);
    expect(result.calls[1]).toEqual(['match', false]);
    expect(result.out).toBe('matched');
  });

  it('gives the program the tokenizer folder on this Mac in place of its name on Hugging Face', () => {
    const script = `
import sys, types
asked = []
class AutoTokenizer:
    @classmethod
    def from_pretrained(cls, name, *a, **k):
        asked.append(name)
module = types.ModuleType('transformers'); module.AutoTokenizer = AutoTokenizer
sys.modules['transformers'] = module
r.use_local_tokenizer('/words')
AutoTokenizer.from_pretrained('google/umt5-xxl')
AutoTokenizer.from_pretrained('other/model')
print(asked)
`;
    expect(py(script)).toBe("['/words', 'other/model']");
  });

  it('gives the program its timesteps as the model library keeps numbers, not as a plain list', () => {
    const script = `
class MX:
    @staticmethod
    def array(v): return ('array', v)
r.MX = MX
s = r.DmdScheduler(); s.set_timesteps(3)
print(s.timesteps[0], len(s.timesteps[1]))
`;
    expect(py(script)).toBe('array 3');
  });

  it('prints progress, done and failed lines the app can read', () => {
    expect(py("r.say(0.5, 'half  way\\nthere')")).toBe('PROGRESS 0.500 half way there');
  });
});

describe('the TypeScript child', () => {
  it('writes the runner out from the shipped copy into the media folder', () => {
    const file = materialiseClipRunner(path.join(scratch, 'runner'));
    expect(readFileSync(file, 'utf8')).toBe(CLIP_RUNNER_SOURCE);
    expect(materialiseClipRunner(path.join(scratch, 'runner'))).toBe(file);
  });

  it('gives the program its arguments in order, with the frames and size from the request', () => {
    expect(clipArgs(RUN)).toEqual(['--model-dir', '/models/fast', '--tokenizer-dir', '/models/words', '--picture', '/pics/still.png', '--prompt', 'A cat sits by a window. Fixed camera.', '--out', '/out/clip.mp4', '--width', '832', '--height', '480', '--frames', '101', '--seed', '7']);
  });

  it('reads the lines it knows and ignores the rest', () => {
    expect(parseClipLine('PROGRESS 0.350 Making the clip, step 1 of 3.')).toEqual({ kind: 'progress', fraction: 0.35, words: 'Making the clip, step 1 of 3.' });
    expect(parseClipLine('DONE /out/clip.mp4 97')).toEqual({ kind: 'done', file: '/out/clip.mp4', framesKept: 97 });
    expect(parseClipLine('FAILED The clip could not be made. Try again.')).toEqual({ kind: 'failed', words: 'The clip could not be made. Try again.' });
    expect(parseClipLine('some library warning')).toBeNull();
  });

  it('reports progress as it comes and ends with the file when the program says done', async () => {
    const says: Array<[string, number | null]> = [];
    const spawn = (_c: string, args: string[], onLine: (l: string) => void): ClipChild => {
      expect(args[0]).toBe('/runner/clipRunner.py');
      queueMicrotask(() => {
        onLine('PROGRESS 0.100 Making the clip.');
        onLine('noise from a library');
        onLine('DONE /out/clip.mp4 97');
      });
      return { kill: () => true, exited: Promise.resolve({ code: 0, couldNotStart: false }) };
    };
    const out = await runClipChild(RUN, { python: '/venv/bin/python', script: '/runner/clipRunner.py', spawn }, { signal: new AbortController().signal, says: (l, p) => says.push([l, p]) });
    expect(out).toEqual({ ok: true, out: '/out/clip.mp4', framesKept: 97 });
    expect(says).toEqual([['Making the clip.', 0.1]]);
  });

  it('keeps the program\'s plain failure line, and a plain line when it could not start at all', async () => {
    const fromLine = await runClipChild(RUN, { python: 'py', script: 's', spawn: (_c, _a, onLine) => { onLine('FAILED The clip model ran out of memory.'); return { kill: () => true, exited: Promise.resolve({ code: 1, couldNotStart: false }) }; } }, { signal: new AbortController().signal, says: () => undefined });
    expect(fromLine).toEqual({ ok: false, says: 'The clip model ran out of memory.' });
    const missing = await runClipChild(RUN, { python: 'py', script: 's', spawn: () => ({ kill: () => true, exited: Promise.resolve({ code: null, couldNotStart: true }) }) }, { signal: new AbortController().signal, says: () => undefined });
    expect(missing).toEqual({ ok: false, says: 'The clip program is missing. Set it up again.' });
  });

  it('does not start a child when Stop was pressed first', async () => {
    const controller = new AbortController();
    controller.abort();
    let started = false;
    const out = await runClipChild(RUN, { python: 'py', script: 's', spawn: () => { started = true; return { kill: () => true, exited: Promise.resolve({ code: 0, couldNotStart: false }) }; } }, { signal: controller.signal, says: () => undefined });
    expect(started).toBe(false);
    expect(out).toEqual({ ok: false, says: 'Stopped.', stopped: true });
  });

  it('says the program is missing when its Python cannot be started at all', async () => {
    const child = spawnClipChild(path.join(scratch, 'no-such-python'), [], () => undefined);
    expect(await child.exited).toEqual({ code: null, couldNotStart: true });
  });

  it('ends a running real child at once when Stop is pressed, and reports it stopped', async () => {
    const script = path.join(scratch, 'waits.py');
    writeFileSync(script, "import sys\nprint('PROGRESS 0.500 Halfway.', flush=True)\nsys.stdin.read()\n");
    const controller = new AbortController();
    const says: string[] = [];
    const started = Date.now();
    const run = runClipChild(RUN, { python: 'python3', script, spawn: spawnClipChild }, {
      signal: controller.signal,
      says: (line) => {
        says.push(line);
        if (line === 'Halfway.') controller.abort();
      },
    });
    const out = await run;
    expect(out).toEqual({ ok: false, says: 'Stopped.', stopped: true });
    expect(says).toEqual(['Halfway.']);
    expect(Date.now() - started).toBeLessThan(4000);
  });

});
