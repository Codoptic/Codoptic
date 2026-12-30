import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stateDir } from './paths';

/** cloud is the speech service Codoptic has always used. mac keeps the audio on this Mac. */
export const SPEECH_ENGINES = ['cloud', 'mac'] as const;
export type SpeechEngine = (typeof SPEECH_ENGINES)[number];

export interface SpeechSettings {
  engine: SpeechEngine;
  /** A model folder on this Mac, or a Hugging Face repository name. Null until one is chosen. */
  model: string | null;
}

const DEFAULTS: SpeechSettings = { engine: 'cloud', model: null };
const file = () => path.join(stateDir(), 'speech.json');

export function readSpeechSettings(): SpeechSettings {
  try {
    const value = JSON.parse(readFileSync(file(), 'utf8')) as Partial<SpeechSettings>;
    return {
      engine: SPEECH_ENGINES.includes(value.engine as SpeechEngine) ? (value.engine as SpeechEngine) : DEFAULTS.engine,
      model: typeof value.model === 'string' && value.model.trim() ? value.model.trim() : null,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Saves the change and returns the whole setting. A file written by another process is replaced in one step. */
export function writeSpeechSettings(patch: Partial<SpeechSettings>): SpeechSettings {
  const next = { ...readSpeechSettings(), ...patch };
  mkdirSync(path.dirname(file()), { recursive: true });
  const temp = `${file()}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  renameSync(temp, file());
  return next;
}
