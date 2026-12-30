'use client';

import { Mic, MicOff, Square, Volume2, VolumeX, X } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { microphoneProblem, type Transcribe } from '@/components/code-space/voice/useVoiceInput';
import Link from 'next/link';
import { IconButton } from '@/components/ui';
import { Face, type FaceLook, type FaceState } from './Face';
import { echoes, heardWords, initialTurn, speakable, turnReducer } from './voiceTurn';
import { addLevel, looksSteady, newLevelStats, type LevelStats } from '@/lib/speech/steadySound';

export interface VoiceModeProps {
  /** Turns the recording into words: the existing cloud transcription. */
  transcribe: Transcribe;
  /** Sends the person's words to Tic. `interrupted` is what Tic had read aloud before they spoke over it. Resolves with ok, or why it did not go. */
  say: (text: string, interrupted?: string) => Promise<{ ok: boolean; error?: string }>;
  /** The reply being written, as it streams. Null when there is none. */
  liveText: string | null;
  /** The person's message being answered now, so an earlier reply is not read as the answer. */
  asked?: string | null;
  /** The newest finished reply. */
  reply: { id: string; text: string } | null;
  /** Tic is working. */
  busy: boolean;
  /** An approval or choice is waiting on screen. Voice never answers it. */
  waiting: boolean;
  colour: string;
  look: FaceLook;
  onClose: () => void;
}

/** A pause this long after speech ends the turn. */
const QUIET_MS = 1200;
/** The longest one turn can run before it is ended. */
const CAP_MS = 60_000;
/** Speech at arm's length is well above this; a muted microphone is below it. */
const SPEECH_LEVEL = 0.015;
const METER_MS = 50;
/** Speaking over Tic counts only when the sound stays above this level for BARGE_MS: a cough is shorter, and Tic's own voice is weaker after echo cancellation. */
const BARGE_LEVEL = 0.05;
const BARGE_MS = 400;
/**
 * System speech does not pass through the browser's echo cancellation, so through loudspeakers the microphone hears Tic. The
 * first moment of speech sets how loud that is, and only a clearly louder sound counts.
 */
const ECHO_SAMPLE_MS = 700;
const OVER_ECHO = 1.8;
/** After an interruption, this long with no speech means nobody spoke. */
const FALSE_ALARM_MS = 3000;
/** Saved on this Mac: on by default. */
const BARGE_KEY = 'codoptic.tic.interruptBySpeech';
/** If the browser has not started a sentence by then, it needs a tap (iOS). */
const SPEAK_START_MS = 3000;
/** A browser can drop a sentence's end: then it counts as read after this long, far more than it takes to say. */
const SPEAK_END_MS = 5000;
const SPEAK_END_MS_PER_CHAR = 150;
const RECORDING_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** One open microphone: the recorder, its level meter and what it has taken in so far. */
interface Mic {
  stream: MediaStream;
  recorder: MediaRecorder;
  ctx: AudioContext | null;
  timer: ReturnType<typeof setInterval> | null;
  chunks: Blob[];
  type: string;
  startedAt: number;
  lastLoud: number;
  heard: boolean;
  /** False when the sound level cannot be read: then only the 60 s cap ends a turn. */
  measured: boolean;
  /** Opened because the person seemed to speak over Tic. */
  afterInterrupt: boolean;
  /** How steady the loud sound was, to tell a tone or hum from speech before anything is sent. */
  levels: LevelStats;
}

function speechVoice(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return null;
  return window.speechSynthesis;
}

/** iOS starts sound only after a tap, so the first listen waits for one. */
function needsTap(): boolean {
  return typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
}

function interruptBySpeechOn(): boolean {
  try {
    return window.localStorage.getItem(BARGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function releaseTracks(mic: Mic) {
  mic.stream.getTracks().forEach((track) => track.stop());
  void mic.ctx?.close().catch(() => undefined);
}

function stopMeter(mic: Mic) {
  if (mic.timer !== null) clearInterval(mic.timer);
  mic.timer = null;
}

/**
 * Hands-free talk with Tic on a full-screen sheet. It listens, ends the turn after a pause, sends the words to Tic and
 * reads the reply aloud sentence by sentence. The microphone is never open while Tic speaks.
 */
export function VoiceMode({ transcribe, say, liveText, asked, reply, busy, waiting, colour, look, onClose }: VoiceModeProps) {
  const [s, dispatch] = useReducer(turnReducer, undefined, initialTurn);
  const [bargeIn, setBargeIn] = useState(interruptBySpeechOn);
  /** The note is about speech to text, so it links to where the speech setting is. */
  const [speechProblem, setSpeechProblem] = useState(false);
  const latest = useRef({ transcribe, say, onClose });
  const mic = useRef<Mic | null>(null);
  /** Changes on every open and drop, so a late microphone or result is released or ignored. */
  const generation = useRef(0);
  const transcribing = useRef<AbortController | null>(null);
  /** The token of the sentence being read, or null when nothing is. */
  const speakingFor = useRef<number | null>(null);
  const token = useRef(0);
  /** The sentence being read: some browsers never report the end of one that nothing holds. */
  const utteranceHeld = useRef<SpeechSynthesisUtterance | null>(null);
  /** What Tic was saying when it was spoken over, until the next listen has dealt with it. */
  const spokenOver = useRef<string | null>(null);
  const replyId = useRef<string | null>(null);
  /** The words being read now and before them, to tell Tic's own voice from the person's. */
  const sentenceNow = useRef('');

  useEffect(() => {
    latest.current = { transcribe, say, onClose };
    sentenceNow.current = [s.spoken, s.queue[0]].filter(Boolean).join(' ');
  });

  const cancelSpeech = useCallback(() => {
    token.current += 1;
    speakingFor.current = null;
    speechVoice()?.cancel();
  }, []);

  const dropMic = useCallback(() => {
    generation.current += 1;
    const current = mic.current;
    mic.current = null;
    if (!current) return;
    stopMeter(current);
    if (current.recorder.state !== 'inactive') {
      current.recorder.ondataavailable = null;
      current.recorder.onstop = null;
      current.recorder.stop();
    }
    releaseTracks(current);
  }, []);

  const dropAll = useCallback(() => {
    dropMic();
    cancelSpeech();
    transcribing.current?.abort();
    transcribing.current = null;
  }, [dropMic, cancelSpeech]);

  /** The microphone heard Tic, not the person: speaking over it goes off for this sheet and the reply is read on. */
  const falseAlarm = useCallback(() => {
    spokenOver.current = null;
    setBargeIn(false);
    dispatch({ type: 'false-alarm' });
  }, []);

  /** Nothing to send: the sound was not speech. Listens again quietly, or counts as a false alarm when Tic was being spoken over. */
  const heardNoSpeech = useCallback(() => {
    if (spokenOver.current !== null) return falseAlarm();
    dispatch({ type: 'quiet' });
  }, [falseAlarm]);

  const transcribeNow = useCallback(async (recording: Blob, steady: boolean) => {
    // A steady tone or hum is never sent to the model: it is not speech.
    if (steady) return heardNoSpeech();
    const controller = new AbortController();
    transcribing.current = controller;
    try {
      const data = await latest.current.transcribe(recording, controller.signal);
      if (controller.signal.aborted) return;
      if (!data.ok && data.error) {
        // The server's own words, such as "Speech on this Mac is not set up yet."
        setSpeechProblem(true);
        dispatch({ type: 'transcribe-failed', note: data.error });
        return;
      }
      if (!data.ok || typeof data.text !== 'string') throw new Error('not transcribed');
      // Empty text means the model, after its own confidence check, heard no speech: listen again quietly.
      if (data.text.trim() === '') return heardNoSpeech();
      const words = heardWords(data.text);
      const said = spokenOver.current;
      if (said !== null && (!words || echoes(words, said))) return falseAlarm();
      spokenOver.current = null;
      dispatch(words ? { type: 'heard', words } : { type: 'nothing-heard' });
    } catch {
      if (controller.signal.aborted) return;
      setSpeechProblem(true);
      dispatch({ type: 'transcribe-failed', note: 'Those words could not be read. Try again.' });
    }
  }, [falseAlarm, heardNoSpeech]);

  /** The turn is over: the recording is kept, the microphone is closed, and the words are read. */
  const endTurn = useCallback((current: Mic) => {
    if (mic.current !== current) return;
    mic.current = null;
    setSpeechProblem(false);
    generation.current += 1;
    stopMeter(current);
    const finished = new Promise<Blob>((resolve) => {
      const done = () => {
        releaseTracks(current);
        resolve(new Blob(current.chunks, { type: current.type }));
      };
      if (current.recorder.state === 'inactive') return done();
      current.recorder.onstop = done;
      current.recorder.stop();
    });
    dispatch({ type: 'pause' });
    const steady = looksSteady(current.levels);
    void finished.then((recording) => transcribeNow(recording, steady));
  }, [transcribeNow]);

  const openMic = useCallback(async () => {
    const mine = ++generation.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      if (mine === generation.current) dispatch({ type: 'mic-failed', note: microphoneProblem(error) });
      return;
    }
    if (mine !== generation.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const type = typeof MediaRecorder === 'undefined' ? undefined : RECORDING_TYPES.find((option) => MediaRecorder.isTypeSupported(option));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 32_000 });
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      dispatch({ type: 'mic-failed', note: microphoneProblem(new Error('recorder')) });
      return;
    }
    const now = Date.now();
    const current: Mic = { stream, recorder, ctx: null, timer: null, chunks: [], type: recorder.mimeType || type || 'audio/webm', startedAt: now, lastLoud: now, heard: false, measured: false, afterInterrupt: spokenOver.current !== null, levels: newLevelStats() };
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) current.chunks.push(event.data);
    };
    mic.current = current;

    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
      current.ctx = ctx;
      current.measured = true;
      const wave = new Float32Array(analyser.fftSize);
      current.timer = setInterval(() => {
        analyser.getFloatTimeDomainData(wave);
        let sum = 0;
        for (const value of wave) sum += value * value;
        const loud = Math.sqrt(sum / wave.length);
        const at = Date.now();
        if (loud > SPEECH_LEVEL) {
          current.heard = true;
          current.lastLoud = at;
          addLevel(current.levels, loud, at);
          dispatch({ type: 'speech' });
        }
        if (current.afterInterrupt && !current.heard && at - current.startedAt >= FALSE_ALARM_MS) return falseAlarm();
        if (current.heard && current.measured && at - current.lastLoud >= QUIET_MS) return endTurn(current);
        if (at - current.startedAt >= CAP_MS) {
          // A turn with no speech in it is not sent: start the recording again.
          if (current.heard) return endTurn(current);
          current.chunks = [];
          current.startedAt = at;
        }
      }, METER_MS);
    } catch {
      // Without a meter the turn still records. It counts as heard, and only the 60 s cap ends it.
      current.heard = true;
      dispatch({ type: 'speech' });
      dispatch({ type: 'note', note: 'The sound level cannot be read here, so a turn ends after 60 seconds.' });
    }
    recorder.start(1000);
  }, [endTurn, falseAlarm]);

  // Start once. On iOS the first listen waits for a tap.
  useEffect(() => {
    dispatch({ type: 'start', needsTap: needsTap() });
    const onHide = () => {
      if (!document.hidden) return;
      dropAll();
      dispatch({ type: 'hide' });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') latest.current.onClose();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('keydown', onKey);
      dropAll();
    };
  }, [dropAll]);

  const listening = s.phase === 'listening' && !s.muted;
  useEffect(() => {
    if (listening) void openMic();
    else dropMic();
  }, [listening, openMic, dropMic]);

  // Replies: live text first, then the finished reply, then whether Tic is still busy. Order matters: the rest of a
  // reply must be queued before a busy-off can end the turn.
  useEffect(() => {
    if (liveText !== null) dispatch({ type: 'live', text: liveText, asked });
  }, [liveText, asked]);
  useEffect(() => {
    replyId.current = reply?.id ?? null;
    if (reply) dispatch({ type: 'reply', id: reply.id, text: reply.text, asked });
  }, [reply, asked]);
  useEffect(() => {
    dispatch({ type: 'busy', on: busy, asked });
  }, [busy, asked]);
  useEffect(() => {
    dispatch({ type: 'waiting', on: waiting });
  }, [waiting]);

  // While Tic is read aloud, a sustained sound from the microphone is the person speaking over it. Echo cancellation is
  // asked of the browser, so Tic's own voice from the speaker should not reach the threshold.
  const bargeOn = s.phase === 'speaking' && bargeIn && !s.muted;
  useEffect(() => {
    if (!bargeOn) return;
    let gone = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    void navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then((got) => {
      if (gone) {
        got.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = got;
      try {
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(got).connect(analyser);
        const wave = new Float32Array(analyser.fftSize);
        let since: number | null = null;
        let echo = 0;
        const opened = Date.now();
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(wave);
          let sum = 0;
          for (const value of wave) sum += value * value;
          const at = Date.now();
          const loud = Math.sqrt(sum / wave.length);
          if (at - opened < ECHO_SAMPLE_MS) {
            echo = Math.max(echo, loud);
            return;
          }
          if (loud <= Math.max(BARGE_LEVEL, echo * OVER_ECHO)) {
            since = null;
            return;
          }
          since ??= at;
          if (at - since >= BARGE_MS) {
            cancelSpeech();
            spokenOver.current = sentenceNow.current;
            dispatch({ type: 'interrupt' });
          }
        }, METER_MS);
      } catch {
        // Without a meter Tic simply finishes; the Stop button still works.
      }
    }).catch(() => undefined);
    return () => {
      gone = true;
      if (timer !== null) clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      void ctx?.close().catch(() => undefined);
    };
  }, [bargeOn, cancelSpeech]);

  // Words go to Tic once; the result comes back for this turn only.
  const sentTurn = useRef<number | null>(null);
  useEffect(() => {
    if (s.phase !== 'thinking' || !s.sending || s.words === null) return;
    // Hiding the page and coming back must not send the same words a second time.
    if (sentTurn.current === s.turn) return;
    sentTurn.current = s.turn;
    const turn = s.turn;
    const baseline = replyId.current;
    const heard = s.interrupted;
    const sent = heard ? latest.current.say(s.words, heard) : latest.current.say(s.words);
    void sent.then(
      (result) => dispatch({ type: 'sent', turn, ok: result.ok, error: result.error, baseline }),
      () => dispatch({ type: 'sent', turn, ok: false, baseline }),
    );
  }, [s.phase, s.sending, s.turn, s.words, s.interrupted]);

  // An approval stops any sentence being read: the approval line is said instead.
  useEffect(() => {
    if (s.phase === 'waiting') cancelSpeech();
  }, [s.phase, cancelSpeech]);

  // Reads the first queued sentence. One at a time; the next starts when this one ends.
  useEffect(() => {
    if (s.phase !== 'speaking' && s.phase !== 'waiting') return;
    const head = s.queue[0];
    if (head === undefined || speakingFor.current !== null) return;
    const mine = ++token.current;
    speakingFor.current = mine;
    const finish = () => {
      if (token.current !== mine) return;
      speakingFor.current = null;
      dispatch({ type: 'said' });
    };
    const text = speakable(head);
    if (!text) return finish();
    const voice = speechVoice();
    // No cleanup here: a queue change must not cancel the timers that end this sentence. Each one checks its token.
    if (!voice || typeof SpeechSynthesisUtterance === 'undefined') {
      dispatch({ type: 'note', note: 'Speech is not available in this browser. The words are on screen.' });
      window.setTimeout(finish, 0);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utteranceHeld.current = utterance;
    let started = false;
    let overrun: number | undefined;
    const ended = () => {
      window.clearTimeout(watch);
      window.clearTimeout(overrun);
      finish();
    };
    const watch = window.setTimeout(() => {
      if (token.current !== mine || started) return;
      cancelSpeech();
      dispatch({ type: 'blocked', note: 'Tap the face to hear Tic.' });
    }, SPEAK_START_MS);
    utterance.onstart = () => {
      started = true;
      window.clearTimeout(watch);
      overrun = window.setTimeout(() => {
        if (token.current !== mine) return;
        voice.cancel();
        ended();
      }, SPEAK_END_MS + text.length * SPEAK_END_MS_PER_CHAR);
    };
    utterance.onend = ended;
    utterance.onerror = (event?: { error?: string }) => {
      // Cancelling is how a sentence is stopped on purpose; anything else means the person heard nothing.
      if (token.current === mine && event?.error && event.error !== 'interrupted' && event.error !== 'canceled') {
        dispatch({ type: 'note', note: 'This browser could not read that aloud. The words are on screen.' });
      }
      ended();
    };
    voice.speak(utterance);
  }, [s.phase, s.queue, cancelSpeech]);

  const stopSpeaking = () => {
    cancelSpeech();
    dispatch({ type: 'stop' });
  };
  const toggleBargeIn = () => {
    const next = !bargeIn;
    setBargeIn(next);
    try {
      window.localStorage.setItem(BARGE_KEY, next ? 'on' : 'off');
    } catch {
      // Without storage the choice lasts for this sheet only.
    }
  };
  const onFace = () => {
    if (s.phase === 'speaking') return stopSpeaking();
    if (s.phase === 'off') {
      // A tap is what lets iOS start sound: an empty utterance is spoken inside the tap.
      try {
        speechVoice()?.speak(new SpeechSynthesisUtterance(''));
      } catch {
        // Without sound the turn still runs and the words stay on screen.
      }
      dispatch({ type: 'tap' });
    }
  };
  const close = () => {
    dropAll();
    latest.current.onClose();
  };

  const face: FaceState =
    s.phase === 'speaking' ? 'working'
      : s.phase === 'waiting' ? 'asking'
        : s.phase === 'thinking' ? (s.sending ? 'done' : 'thinking')
          : listening ? 'listening' : 'idle';
  const status =
    s.phase === 'listening' ? (s.muted ? 'Mic muted' : 'Listening')
      : s.phase === 'thinking' ? (s.sending ? 'Got it' : 'Thinking')
        : s.phase === 'speaking' ? 'Speaking'
          : s.phase === 'waiting' ? 'Waiting for you'
            : s.muted ? 'Mic muted' : 'Paused';
  const faceLabel = s.phase === 'speaking' ? 'Stop speaking' : 'Start listening';
  // The face is a button only when a tap does something: stop speaking, or start listening after a pause.
  const faceTappable = s.phase === 'speaking' || s.phase === 'off';
  const shown = s.turn > 0 ? (liveText ?? reply?.text ?? '') : '';

  return (
    <div role="dialog" aria-modal="true" aria-label="Talk to Tic" className="fixed inset-0 z-50 flex flex-col items-center bg-ink-950 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-[max(12px,env(safe-area-inset-top))] text-ink-100">
      <div className="flex w-full max-w-md shrink-0 items-center justify-between">
        <h2 className="text-base font-semibold">Talk to Tic</h2>
        <IconButton icon={X} tone="plain" className="!h-11 !w-11" label="Close" tip="Close" onClick={close} />
      </div>
      <div className="flex min-h-0 w-full max-w-md flex-1 flex-col items-center justify-center gap-4">
        {faceTappable ? (
          <button type="button" aria-label={faceLabel} onClick={onFace} className="flex items-center justify-center rounded-full p-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <Face state={face} colour={colour} look={look} size={168} decorative className="h-[min(168px,36vh)] w-[min(168px,36vh)]" />
          </button>
        ) : (
          <div className="flex items-center justify-center p-3">
            <Face state={face} colour={colour} look={look} size={168} decorative className="h-[min(168px,36vh)] w-[min(168px,36vh)]" />
          </div>
        )}
        <p role="status" className="text-xl font-semibold">{status}</p>
        {s.note && <p className="max-w-sm text-center text-sm text-warn">{s.note}</p>}
        {s.note && speechProblem && (
          <Link href="/settings#speech" className="ui-target inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline">
            Change where speech is turned into words
          </Link>
        )}
        {s.turn > 0 && (
          <div className="max-h-[28vh] w-full overflow-y-auto text-center text-base leading-6 text-ink-300">
            {s.words && <p>You said: {s.words}</p>}
            {shown && <p className="mt-2 text-ink-100">{shown}</p>}
          </div>
        )}
      </div>
      <div className="flex w-full max-w-md shrink-0 flex-wrap items-center justify-center gap-3">
        <IconButton icon={s.muted ? MicOff : Mic} tone={s.muted ? 'warn' : 'plain'} className="!h-11 !w-11" pressed={s.muted} label={s.muted ? 'Unmute mic' : 'Mute mic'} tip={s.muted ? 'Unmute mic' : 'Mute mic'} onClick={() => dispatch({ type: 'mute', on: !s.muted })} />
        <IconButton icon={bargeIn ? Volume2 : VolumeX} tone="plain" className="!h-11 !w-11" pressed={bargeIn} label={bargeIn ? 'Speaking over Tic stops it: on' : 'Speaking over Tic stops it: off'} tip={bargeIn ? 'Speaking over Tic stops it: on' : 'Speaking over Tic stops it: off'} onClick={toggleBargeIn} />
        {s.phase === 'speaking' && (
          <IconButton icon={Square} tone="stop" filled className="!h-11 !w-11" label="Stop speaking" tip="Stop speaking" onClick={stopSpeaking} />
        )}
      </div>
    </div>
  );
}
