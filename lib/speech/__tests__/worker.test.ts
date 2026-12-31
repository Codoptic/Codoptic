import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { LocalSpeechError, SpeechWorker, type Launch } from '../worker';

interface Request {
  id: number;
  op: string;
  path: string;
}

/** A fake worker process. It answers each request with the reply the test chooses. */
class FakeWorker extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly requests: Request[] = [];
  killed = false;
  stdin = {
    write: (line: string) => {
      const request = JSON.parse(line) as Request;
      this.requests.push(request);
      setImmediate(() => this.answer(request, this));
      return true;
    },
  };
  constructor(private readonly answer: (request: Request, child: FakeWorker) => void, private readonly loads: 'ready' | 'error' | 'silent' = 'ready') {
    super();
    setImmediate(() => {
      if (this.loads === 'ready') this.say({ event: 'ready', backend: 'mlx', model: 'm' });
      if (this.loads === 'error') this.say({ event: 'error', code: 'model', message: 'The speech model could not be loaded: no weights' });
    });
  }
  say(message: object) {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }
  kill() {
    this.killed = true;
    setImmediate(() => this.emit('exit', null));
    return true;
  }
}

const request = (file = '/tmp/x/speech.webm', signal?: AbortSignal) => ({ command: 'python', args: ['worker.py'], key: 'mlx|m', file, signal });

describe('SpeechWorker', () => {
  it('starts once, loads the model, and returns the text of each recording', async () => {
    const children: FakeWorker[] = [];
    const launch: Launch = () => {
      const child = new FakeWorker((req) => child.say({ id: req.id, ok: true, text: `heard ${req.path.split('/').pop()}` }));
      children.push(child);
      return child as unknown as ReturnType<Launch>;
    };
    const worker = new SpeechWorker(launch);
    expect(await worker.transcribe(request('/tmp/x/a.webm'))).toBe('heard a.webm');
    expect(await worker.transcribe(request('/tmp/x/b.webm'))).toBe('heard b.webm');
    expect(children).toHaveLength(1);
    expect(children[0]!.requests.map((r) => r.op)).toEqual(['transcribe', 'transcribe']);
  });

  it('drops what the model heard only as noise, using its confidence for each piece', async () => {
    const launch: Launch = () => {
      const child = new FakeWorker((req) =>
        child.say({
          id: req.id,
          ok: true,
          text: 'Thank you. Remind me at 3pm.',
          segments: [
            { text: ' Thank you.', no_speech_prob: 0.92, avg_logprob: -1.7, compression_ratio: 0.9 },
            { text: ' Remind me at 3pm.', no_speech_prob: 0.02, avg_logprob: -0.2, compression_ratio: 1.3 },
          ],
        }),
      );
      return child as unknown as ReturnType<Launch>;
    };
    expect(await new SpeechWorker(launch).transcribe(request())).toBe('Remind me at 3pm.');
  });

  it('returns empty text when a tone is all the model heard', async () => {
    const launch: Launch = () => {
      const child = new FakeWorker((req) =>
        child.say({ id: req.id, ok: true, text: 'Thank you.', segments: [{ text: ' Thank you.', no_speech_prob: 0.92, avg_logprob: -1.7, compression_ratio: 0.9 }] }),
      );
      return child as unknown as ReturnType<Launch>;
    };
    expect(await new SpeechWorker(launch).transcribe(request())).toBe('');
  });

  it('starts again for a different model, and stops the old process first', async () => {
    const children: FakeWorker[] = [];
    const launch: Launch = () => {
      const child = new FakeWorker((req) => child.say({ id: req.id, ok: true, text: 'ok' }));
      children.push(child);
      return child as unknown as ReturnType<Launch>;
    };
    const worker = new SpeechWorker(launch);
    await worker.transcribe(request());
    await worker.transcribe({ ...request(), key: 'mlx|other' });
    expect(children).toHaveLength(2);
    expect(children[0]!.killed).toBe(true);
  });

  it('reports a model that will not load as a readable error', async () => {
    const launch: Launch = () => new FakeWorker(() => undefined, 'error') as unknown as ReturnType<Launch>;
    const error = await new SpeechWorker(launch).transcribe(request()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalSpeechError);
    expect((error as LocalSpeechError).code).toBe('model');
    expect((error as LocalSpeechError).message).toMatch(/could not be loaded/);
  });

  it('turns a failed recording into its own message, with no cloud fallback', async () => {
    const launch: Launch = () => {
      const child = new FakeWorker((req) => child.say({ id: req.id, ok: false, code: 'no-ffmpeg', message: 'FFmpeg is needed to read this recording. Install it with brew install ffmpeg.' }));
      return child as unknown as ReturnType<Launch>;
    };
    const error = await new SpeechWorker(launch).transcribe(request()).catch((e: unknown) => e);
    expect((error as LocalSpeechError).code).toBe('no-ffmpeg');
    expect((error as LocalSpeechError).message).toBe('FFmpeg is needed to read this recording. Install it with brew install ffmpeg.');
  });

  it('says the set-up message when the program cannot be started', async () => {
    const launch: Launch = () => {
      throw new Error('ENOENT');
    };
    const error = await new SpeechWorker(launch).transcribe(request()).catch((e: unknown) => e);
    expect((error as LocalSpeechError).code).toBe('not-set-up');
    expect((error as LocalSpeechError).message).toMatch(/not set up yet/);
  });

  it('a cancelled recording stops the process and rejects', async () => {
    const controller = new AbortController();
    const children: FakeWorker[] = [];
    const launch: Launch = () => {
      const child = new FakeWorker(() => undefined);
      children.push(child);
      return child as unknown as ReturnType<Launch>;
    };
    const pending = new SpeechWorker(launch).transcribe(request('/tmp/x/a.webm', controller.signal));
    setTimeout(() => controller.abort(), 20);
    const error = await pending.catch((e: unknown) => e);
    expect((error as LocalSpeechError).message).toMatch(/cancelled/);
    expect(children[0]!.killed).toBe(true);
  });
});
