import { describe, expect, it } from 'vitest';
import { runClipChild, type ClipChild, type ClipRun } from '../clipChild';

const run: ClipRun = { modelDir: '/m', tokenizerDir: '/t', picture: '/p.png', prompt: 'x', out: '/o.mp4', width: 832, height: 480, frames: 101, seed: 1 };

/** A child that ignores both the polite stop and the forced one: it never ends. */
function stubbornChild(signals: string[]): ClipChild {
  return {
    kill: (signal) => {
      signals.push(signal);
      return true;
    },
    exited: new Promise(() => undefined),
  };
}

describe('stopping a clip program that will not end', () => {
  it('stops waiting for it after the forced stop, so the lock can be freed', async () => {
    const signals: string[] = [];
    const controller = new AbortController();
    const pending = runClipChild(run, { python: 'py', script: 's', spawn: () => stubbornChild(signals), stopWaitMs: 5 }, { signal: controller.signal, says: () => undefined });
    controller.abort();
    const outcome = await pending;
    expect(outcome).toMatchObject({ ok: false, stopped: true });
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('a child that ends on the polite stop is still reported as stopped', async () => {
    const controller = new AbortController();
    let end: (value: { code: number | null; couldNotStart: boolean }) => void = () => undefined;
    const child: ClipChild = { kill: () => (end({ code: 0, couldNotStart: false }), true), exited: new Promise((resolve) => (end = resolve)) };
    const pending = runClipChild(run, { python: 'py', script: 's', spawn: () => child, stopWaitMs: 5_000 }, { signal: controller.signal, says: () => undefined });
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, says: 'Stopped.', stopped: true });
  });
});
