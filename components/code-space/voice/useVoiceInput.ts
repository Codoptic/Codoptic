'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { fetchWithTimeout } from '@/lib/code-space/client/fetchWithTimeout';
import { addLevel, looksSteady, newLevelStats, type LevelStats } from '@/lib/speech/steadySound';

/** idle, asking for the microphone, listening, turning speech into words, or a recording that could not be sent. */
export type VoiceState = 'idle' | 'starting' | 'listening' | 'writing' | 'failed';

export interface VoiceInput {
  state: VoiceState;
  /** What went wrong, in words for the person. Also set while idle, for a microphone that cannot be used. */
  problem: string | null;
  startedAt: number;
  /** Loudness from 0 to 1, read by the level bars on every frame. */
  level: RefObject<number>;
  start: () => void;
  finish: () => void;
  cancel: () => void;
  retry: () => void;
}

export const MOST_MS = 10 * 60_000;
const QUIET_MS = 60_000;
const SHORTEST_MS = 400;
/** Below the server's limit, with room for the last chunk. */
const MOST_BYTES = 3_700_000;
/** Speech at arm's length is well above this; a muted microphone is below it. */
const HEARD = 0.015;
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

export type Transcribe = (recording: Blob, signal: AbortSignal) => Promise<{ ok: boolean; text?: string; error?: string }>;

export const sendToMac: Transcribe = async (blob, signal) => {
  const response = await fetchWithTimeout('/api/transcribe', { method: 'POST', headers: { 'Content-Type': blob.type.split(';')[0] || 'audio/webm' }, body: blob, signal, timeoutMs: 150_000 });
  return { ok: response.ok, ...((await response.json().catch(() => null)) as { text?: string; error?: string } | null) };
};

export function microphoneProblem(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is blocked. Allow it for this page in your browser’s and your device’s privacy settings.';
  if (name === 'NotFoundError') return 'No microphone was found. Connect one and try again.';
  if (name === 'NotReadableError') return 'Another app is using the microphone. Close it and try again.';
  return 'This browser cannot record here. Open Codoptic at localhost or over https.';
}

interface Session {
  stream: MediaStream;
  recorder: MediaRecorder;
  audio: AudioContext | null;
  frame: number;
  chunks: Blob[];
  bytes: number;
  loudest: number;
  /** How steady the loud sound was: a tone or hum is not sent. */
  levels: LevelStats;
  lastHeard: number;
  startedAt: number;
  dropped: boolean;
}

/** Records from the microphone and hands back what was said. It never sends anything to the agent by itself. */
/** The words without the notes a speech model adds for sounds, such as "[music]" or "(silence)". */
export const spoken = (text: string): string => text.replace(/\[[^\]]*\]/g, ' ').replace(/^\s*\([^)]*\)\s*$/, '').replace(/\s+/g, ' ').trim();

export function useVoiceInput(onText: (text: string) => void, transcribe: Transcribe = sendToMac): VoiceInput {
  const [state, setState] = useState<VoiceState>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const level = useRef(0);
  const session = useRef<Session | null>(null);
  const kept = useRef<Blob | null>(null);
  const sending = useRef<AbortController | null>(null);
  const attempt = useRef(0);
  const through = useRef(transcribe);
  const say = useRef(onText);
  useEffect(() => {
    say.current = onText;
  });

  const release = useCallback(() => {
    const current = session.current;
    session.current = null;
    level.current = 0;
    if (!current) return;
    cancelAnimationFrame(current.frame);
    current.stream.getTracks().forEach((track) => track.stop());
    void current.audio?.close().catch(() => undefined);
  }, []);

  const write = useCallback(async (blob: Blob) => {
    kept.current = blob;
    setProblem(null);
    setState('writing');
    const controller = new AbortController();
    sending.current = controller;
    try {
      const data = await through.current(blob, controller.signal);
      if (controller.signal.aborted) return;
      if (!data.ok || typeof data.text !== 'string') throw new Error(data.error ?? 'The words could not be read. Try again.');
      kept.current = null;
      setState('idle');
      const words = spoken(data.text);
      if (words) say.current(words);
      else setProblem('No words were heard. Move closer to the microphone and try again.');
    } catch (error) {
      if (controller.signal.aborted) return;
      setProblem(error instanceof Error && error.name === 'Error' ? error.message : 'Codoptic could not be reached. Your recording is kept, so you can try again.');
      setState('failed');
    }
  }, []);

  const finish = useCallback(() => {
    const current = session.current;
    if (current && current.recorder.state !== 'inactive') current.recorder.stop();
  }, []);

  const cancel = useCallback(() => {
    attempt.current += 1;
    sending.current?.abort();
    kept.current = null;
    const current = session.current;
    if (current) {
      current.dropped = true;
      if (current.recorder.state !== 'inactive') current.recorder.stop();
    }
    release();
    setProblem(null);
    setState('idle');
  }, [release]);

  const start = useCallback(() => {
    if (session.current) return;
    const mine = ++attempt.current;
    setProblem(null);
    setState('starting');
    void (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch (error) {
        if (attempt.current !== mine) return;
        setProblem(microphoneProblem(error));
        setState('idle');
        return;
      }
      // Cancelled while the browser was still asking.
      if (attempt.current !== mine) return stream.getTracks().forEach((track) => track.stop());
      const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      const now = Date.now();
      const current: Session = { stream, recorder, audio: null, frame: 0, chunks: [], bytes: 0, loudest: 0, levels: newLevelStats(), lastHeard: now, startedAt: now, dropped: false };
      session.current = current;

      recorder.ondataavailable = (event) => {
        current.chunks.push(event.data);
        current.bytes += event.data.size;
        const at = Date.now();
        if (current.bytes > MOST_BYTES || at - now > MOST_MS || at - current.lastHeard > QUIET_MS) finish();
      };
      recorder.onstop = () => {
        release();
        if (current.dropped) return;
        const measured = current.audio !== null;
        if (Date.now() - now < SHORTEST_MS) setProblem('That was too short. Speak, then press the tick.');
        // A steady tone or hum is not speech, so it is not sent: the same message as silence.
        else if (measured && (current.loudest < HEARD || looksSteady(current.levels))) setProblem('Nothing was heard. Check that the right microphone is on.');
        else return void write(new Blob(current.chunks, { type: recorder.mimeType || mimeType || 'audio/webm' }));
        setState('idle');
      };
      stream.getAudioTracks()[0]?.addEventListener('ended', finish);

      try {
        const audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(stream).connect(analyser);
        current.audio = audio;
        const wave = new Float32Array(analyser.fftSize);
        const measure = () => {
          analyser.getFloatTimeDomainData(wave);
          const loud = Math.sqrt(wave.reduce((sum, value) => sum + value * value, 0) / wave.length);
          current.loudest = Math.max(current.loudest, loud);
          if (loud > HEARD) {
            current.lastHeard = Date.now();
            addLevel(current.levels, loud, current.lastHeard);
          }
          level.current = Math.min(1, loud * 7);
          current.frame = requestAnimationFrame(measure);
        };
        measure();
      } catch {
        // Without a meter it still records; only the bars and the silence check are missing.
        current.lastHeard = Number.POSITIVE_INFINITY;
      }
      recorder.start(1000);
      setStartedAt(now);
      setState('listening');
    })().catch((error: unknown) => {
      release();
      setProblem(microphoneProblem(error));
      setState('idle');
    });
  }, [finish, release, write]);

  const retry = useCallback(() => {
    if (kept.current) void write(kept.current);
  }, [write]);

  // Leaving the page turns the microphone off.
  useEffect(
    () => () => {
      attempt.current += 1;
      sending.current?.abort();
      if (session.current) session.current.dropped = true;
      release();
    },
    [release],
  );

  return { state, problem, startedAt, level, start, finish, cancel, retry };
}
