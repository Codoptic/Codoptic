/**
 * The narrator's voice for one line, made by the Mac's own speech (/usr/bin/say). Free, on this Mac, no network. The sound file's real
 * length comes from ffprobe. Word times are not given by say, so they are spread over the voiced part of the sound, found with
 * silencedetect, by each word's syllables. That is the method used here; the on-Mac Whisper in lib/speech is not used.
 * Each line is cached by its words, voice and rate, so a change to one line makes one new sound.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ffmpegPath, ffprobePath, run } from './exec';
import { DEFAULT_VOICE } from './lineVoice';

export interface VoiceInfo { name: string; lang: string }
export interface WordTime { text: string; start: number; end: number }
export interface SpokenFile { file: string; seconds: number; words: WordTime[]; voice: string; rate: number; method: 'syllables-over-voiced-span'; key: string }

const SAY = '/usr/bin/say';
/** Voices that are for fun and never used for a film. Matched on the name before any bracket. */
const JOKE_VOICES = new Set(['albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'deranged', 'eddy', 'flo', 'fred', 'good news', 'grandma', 'grandpa', 'hysterical', 'jester', 'junior', 'kathy', 'organ', 'pipe organ', 'princess', 'ralph', 'reed', 'rocko', 'sandy', 'shelley', 'superstar', 'trinoids', 'whisper', 'wobble', 'zarvox']);
const PREFERRED = ['Karen', 'Lee', 'Catherine', 'Daniel', 'Kate', 'Samantha'];

/** Reads `say -v ?`: lines such as "Karen               en_AU    # Hello!". */
export function parseVoices(output: string): VoiceInfo[] {
  const out: VoiceInfo[] = [];
  for (const line of output.split('\n')) {
    const m = /^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/.exec(line);
    if (m && m[2]?.startsWith('en_') && m[1]) out.push({ name: m[1].trim(), lang: m[2] });
  }
  return out;
}

/** A good English voice: a preferred en_AU or en_GB voice when there is one, else the first that is not a joke. */
export function chooseVoice(voices: VoiceInfo[]): string {
  const usable = voices.filter((v) => !JOKE_VOICES.has(baseName(v.name).toLowerCase()));
  for (const want of PREFERRED) {
    const hit = usable.find((v) => baseName(v.name) === want);
    if (hit) return hit.name;
  }
  return usable[0]?.name ?? 'Samantha';
}
function baseName(name: string): string {
  return (name.split(/\s*\(/)[0] ?? '').trim();
}

/** A rough syllable count: groups of vowels, a silent final e, at least one. Good enough to share time between words. */
export function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 1;
  let n = (w.match(/[aeiouy]+/g) ?? []).length;
  if (/[^aeiou]e$/.test(w) && n > 1 && !/[^aeiou]le$/.test(w)) n -= 1;
  return Math.max(1, n);
}

/** Shares the voiced span between the words, in proportion to their syllables. */
export function spreadWords(text: string, start: number, end: number): WordTime[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const weights = words.map(syllables);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0, end - start);
  let at = start;
  return words.map((w, i) => {
    const from = at;
    at += ((weights[i] ?? 1) / total) * span;
    return { text: w, start: round(from), end: round(at) };
  });
}

export interface Silence { start: number; end: number | null }

/** Reads the silence_start and silence_end lines that ffmpeg's silencedetect prints. */
export function parseSilences(log: string): Silence[] {
  const out: Silence[] = [];
  for (const line of log.split('\n')) {
    const s = /silence_start: ([\d.]+)/.exec(line);
    if (s) out.push({ start: Number(s[1]), end: null });
    const e = /silence_end: ([\d.]+)/.exec(line);
    const open = out[out.length - 1];
    if (e && open && open.end === null) open.end = Number(e[1]);
  }
  return out;
}

/** The part of the sound with a voice: from the end of a leading silence to the start of a trailing one. */
export function voicedSpan(silences: Silence[], duration: number): { start: number; end: number } {
  let start = 0;
  let end = duration;
  const first = silences[0];
  if (first && first.start <= 0.05) start = first.end ?? duration;
  const last = silences[silences.length - 1];
  if (last && last.end === null && last.start > start) end = last.start;
  return { start: round(start), end: round(Math.max(start, end)) };
}

/** A line's sound, if it has been made before, read from the cache without making it. Null when it has not. */
export async function cachedSpoken(text: string, opts: { voice: string; rate: number; cacheDir: string }): Promise<SpokenFile | null> {
  const key = voiceCacheKey({ text: text.trim(), voice: opts.voice, rate: opts.rate });
  return readJson<SpokenFile>(path.join(opts.cacheDir, 'speech', `${key}.json`));
}

export function voiceCacheKey(input: { text: string; voice: string; rate: number }): string {
  return createHash('sha256').update(JSON.stringify(['v1', input.text, input.voice, input.rate])).digest('hex').slice(0, 24);
}

export { DEFAULT_VOICE, lineVoiceOf, voiceFor } from './lineVoice';

let voiceNames: { at: number; names: Set<string> } | null = null;
/** Whether this Mac has a voice of that name (from say). The list is read once every ten minutes. */
export async function voiceOnThisMac(name: string): Promise<boolean> {
  if (!voiceNames || Date.now() - voiceNames.at > 600_000) {
    const list = await listEnglishVoices().catch(() => []);
    voiceNames = { at: Date.now(), names: new Set(list.map((v) => v.name)) };
  }
  return voiceNames.names.has(name);
}

/** The voice that really speaks: the chosen one when this Mac has it, otherwise the default. A film from another Mac may name a voice this one lacks. */
export async function voiceToSpeak(wanted: string): Promise<string> {
  return (await voiceOnThisMac(wanted)) ? wanted : DEFAULT_VOICE;
}

/** The voices this Mac has in English, from say. */
export async function listEnglishVoices(): Promise<VoiceInfo[]> {
  const r = await run(SAY, ['-v', '?'], { nice: false });
  return parseVoices(r.stdout);
}

/**
 * Makes the sound for one line, or returns the cached one. `cacheDir` is the caller's folder; the sound and a small index file are
 * written there. Throws ToolMissingError when ffmpeg is not installed.
 */
export async function speakLine(text: string, opts: { voice: string; rate: number; cacheDir: string; signal?: AbortSignal }): Promise<SpokenFile> {
  const clean = text.trim();
  const key = voiceCacheKey({ text: clean, voice: opts.voice, rate: opts.rate });
  const dir = path.join(opts.cacheDir, 'speech');
  const indexFile = path.join(dir, `${key}.json`);
  const cached = await readJson<SpokenFile>(indexFile);
  if (cached && (await exists(cached.file))) return cached;

  await fs.mkdir(dir, { recursive: true });
  const textFile = path.join(dir, `${key}.txt`);
  const aiff = path.join(dir, `${key}.aiff`);
  const wav = path.join(dir, `${key}.wav`);
  await fs.writeFile(textFile, clean + '\n', { mode: 0o600 });
  const said = await run(SAY, ['-v', opts.voice, '-r', String(opts.rate), '-o', aiff, '-f', textFile], { nice: false, signal: opts.signal });
  if (said.code !== 0) throw new Error(`say could not speak with "${opts.voice}": ${said.stderr.trim() || 'no detail'}`);
  const conv = await run(ffmpegPath(), ['-y', '-v', 'error', '-i', aiff, '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', wav], { signal: opts.signal });
  if (conv.code !== 0) throw new Error(`ffmpeg could not convert the speech: ${conv.stderr.trim()}`);
  const seconds = await durationOf(wav, opts.signal);
  const sd = await run(ffmpegPath(), ['-hide_banner', '-nostats', '-i', wav, '-af', 'silencedetect=noise=-35dB:d=0.12', '-f', 'null', '-'], { signal: opts.signal });
  const span = voicedSpan(parseSilences(sd.stderr), seconds);
  const result: SpokenFile = { file: wav, seconds, words: spreadWords(clean, span.start, span.end), voice: opts.voice, rate: opts.rate, method: 'syllables-over-voiced-span', key };
  await fs.rm(aiff, { force: true });
  await writeJsonAtomic(indexFile, result);
  return result;
}

export async function durationOf(file: string, signal?: AbortSignal): Promise<number> {
  const r = await run(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { signal });
  const seconds = Number(r.stdout.trim());
  if (!Number.isFinite(seconds)) throw new Error(`ffprobe could not read the length of ${path.basename(file)}`);
  return round(seconds);
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}
async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(tmp, file);
}
