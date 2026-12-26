'use client';

import { Check, LoaderCircle, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/ui';
import type { VoiceInput } from './useVoiceInput';

const BARS = 96;
const EVERY_MS = 70;

/** The last few seconds of loudness, newest on the right. */
function LevelBars({ level }: { level: VoiceInput['level'] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const heights = Array<number>(BARS).fill(0);
    const timer = setInterval(() => {
      heights.push(level.current ?? 0);
      heights.shift();
      const bars = box.current?.children;
      if (bars) heights.forEach((height, index) => ((bars[index] as HTMLElement).style.transform = `scaleY(${Math.max(0.1, height)})`));
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, [level]);
  return (
    <div ref={box} aria-hidden className="flex h-6 min-w-0 flex-1 items-center justify-end gap-[3px] overflow-hidden">
      {Array.from({ length: BARS }, (_, index) => (
        <span key={index} className="h-full w-[3px] shrink-0 rounded-full bg-accent" style={{ transform: 'scaleY(0.1)' }} />
      ))}
    </div>
  );
}

function Timer({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span className="shrink-0 text-[13px] tabular-nums text-ink-300">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>;
}

/** Takes the place of the message box's tools while someone speaks: discard on the left, use the words on the right. */
export function VoiceBar({ voice, touch }: { voice: VoiceInput; touch?: boolean }) {
  const size = touch ? '!h-11 !w-11' : '';
  const { state, cancel, finish } = voice;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [cancel]);

  const words = state === 'starting' ? 'Waiting for the microphone…' : state === 'writing' ? 'Writing down what you said…' : voice.problem;
  return (
    <div role="group" aria-label="Voice input" className="flex min-w-0 flex-1 items-center gap-2">
      <IconButton icon={X} label="Discard the recording" shortcut={touch ? undefined : 'Esc'} tone="stop" className={size} onClick={cancel} />
      {state === 'listening' ? (
        <>
          <LevelBars level={voice.level} />
          <Timer startedAt={voice.startedAt} />
        </>
      ) : (
        <p className={`flex min-w-0 flex-1 items-center gap-2 text-[13px] leading-[18px] ${state === 'failed' ? 'text-danger' : 'text-ink-300'}`}>
          {state !== 'failed' && <LoaderCircle size={16} aria-hidden className="shrink-0 animate-spin" />}
          <span role={state === 'failed' ? 'alert' : 'status'}>{words}</span>
        </p>
      )}
      <span role="status" className="sr-only">{state === 'listening' ? 'Listening' : ''}</span>
      {state === 'listening' && <IconButton icon={Check} filled tone="good" label="Stop and write it down" shortcut={touch ? undefined : '⌥V'} className={touch ? `rounded-full ${size}` : 'rounded-xl'} onClick={finish} />}
      {state === 'failed' && <IconButton icon={RotateCw} tone="warn" label="Try again with the same recording" tip="Try again" className={size} onClick={voice.retry} />}
    </div>
  );
}
