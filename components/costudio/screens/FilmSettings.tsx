'use client';

import { kindLabel } from '../model/referenceKind';
import { Play, Trash2, Plus, Upload } from 'lucide-react';
import { useId, useState } from 'react';
import type { MusicMood, Op, Project, Reference } from '@/lib/costudio/types';
import { assetUrl, listenVoice, setMusic } from '../api';
import { VOICES } from '../model/voices';
import { CommitText } from './Commit';
import { LibrarySection } from './Library';
import type { LibraryView } from '../client/useLibrary';

export interface FilmSettingsProps {
  filmId: string;
  project: Project;
  onAct: (ops: Op[], label?: string) => void;
  onUpload: (file: File) => Promise<string>;
  /** The library, shown at the foot of the film's settings. */
  library?: LibraryView;
}

const FONTS = ['Inter', 'Source Serif 4', 'JetBrains Mono'] as const;
const KINDS: Reference['kind'][] = ['person', 'product', 'place', 'style'];
const SECTION = 'grid gap-2 border-t border-ink-800 pt-4';
const LABEL = 'text-xs font-medium uppercase tracking-wide text-ink-400';
const CHECK = 'inline-flex min-h-11 items-center gap-2 text-sm text-ink-100 md:min-h-8';
const BUTTON = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-200 disabled:opacity-40 md:min-h-8';
const MOODS: Array<{ id: MusicMood; label: string }> = [
  { id: 'warm', label: 'Warm' },
  { id: 'bright', label: 'Bright' },
  { id: 'calm', label: 'Calm' },
  { id: 'driving', label: 'Driving' },
  { id: 'tender', label: 'Tender' },
];
const FIELD = 'h-11 w-full min-w-0 rounded-lg border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-9';

/** The film's settings: the look, the people and products, the voice, the music, the captions, and the colours and font. */
export function FilmSettings({ filmId, project, onAct, onUpload, library }: FilmSettingsProps) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Reference['kind']>('person');
  const [look, setLook] = useState('');
  const [refAsset, setRefAsset] = useState<string | null>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [moodsOpen, setMoodsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [musicNote, setMusicNote] = useState<string | null>(null);
  const uid = useId();
  /** Composes the bed in a mood, makes another version, or turns the music off. The film reloads when the server saves it. */
  const composeMusic = async (body: { mood?: MusicMood; off?: true }) => {
    setBusy(true);
    setMusicNote(body.off ? null : 'Making the music.');
    const made = await setMusic(filmId, body);
    setBusy(false);
    setMusicNote(made.ok ? null : made.detail);
  };
  /** Says a line in the chosen voice: the film's own voice file, played here, so a phone hears it too. */
  const listen = async () => {
    const said = await listenVoice(filmId, 'This is how your film will sound.');
    if (!said.ok || !said.asset) return setVoiceNote(said.detail ?? 'The line could not be spoken.');
    setVoiceNote(null);
    await new Audio(assetUrl(filmId, said.asset)).play().catch(() => setVoiceNote('The line was made, but this window would not play it.'));
  };

  const addReference = () => {
    if (!name.trim()) return;
    onAct([{ op: 'set_reference', reference: { id: `${uid}-${Date.now().toString(36)}`, name: name.trim(), kind, look: look.trim(), asset: refAsset } }], 'Add a person or product');
    setName('');
    setLook('');
    setRefAsset(null);
  };

  return (
    <div className="grid gap-4">
      <section aria-label="Look" className="grid gap-2">
        <p className={LABEL}>Look</p>
        <CommitText multiline label="The look of every picture" value={project.look} onCommit={(look) => onAct([{ op: 'set', fields: { look } }], 'Look')} placeholder="Medium, light, colour, lens" />
      </section>

      <section aria-label="People and products" className={SECTION}>
        <p className={LABEL}>People and products</p>
        {project.references.length === 0 ? <p className="text-sm text-ink-400">Add someone or something that must look the same in every shot.</p> : null}
        <ul className="grid gap-2">
          {project.references.map((r) => (
            <li key={r.id} className="flex items-start gap-2 rounded-lg border border-ink-700 p-2">
              {r.asset ? <span className="h-10 w-10 shrink-0 rounded bg-cover bg-center" style={{ backgroundImage: `url("${r.asset}")` }} aria-hidden /> : null}
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate text-sm text-ink-100">{r.name} <span className="text-xs text-ink-400">· {kindLabel(r.kind)}</span></span>
                <span className="break-words text-xs text-ink-400">{r.look || 'No words yet'}</span>
              </div>
              <button type="button" aria-label={`Remove ${r.name}`} onClick={() => onAct([{ op: 'remove_reference', id: r.id }], 'Remove a person or product')} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-danger focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-8 md:w-8"><Trash2 size={16} strokeWidth={1.8} aria-hidden /></button>
            </li>
          ))}
        </ul>
        <div className="grid gap-2 rounded-lg border border-dashed border-ink-700 p-3">
          <label className="grid gap-1 text-xs text-ink-300"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} className={FIELD} placeholder="Ana, or the blue bottle" /></label>
          <label className="grid gap-1 text-xs text-ink-300"><span>Kind</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as Reference['kind'])} className={FIELD}>{KINDS.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}</select>
          </label>
          <label className="grid gap-1 text-xs text-ink-300"><span>Words for every picture</span><textarea value={look} onChange={(e) => setLook(e.target.value)} rows={2} className="w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" placeholder="Short dark hair, green coat" /></label>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-200 md:min-h-8">
              <Upload size={14} strokeWidth={1.8} aria-hidden />{refAsset ? 'Picture added' : 'Add a picture'}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setRefAsset(await onUpload(f)); }} />
            </label>
            <button type="button" onClick={addReference} disabled={!name.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-4 text-sm font-medium text-ink-950 disabled:opacity-40 md:min-h-8"><Plus size={14} aria-hidden />Add</button>
          </div>
        </div>
      </section>

      <section aria-label="Voice" className={SECTION}>
        <p className={LABEL}>Voice</p>
        <label className={CHECK}><input type="checkbox" name="voice-on" checked={project.voice.on} onChange={(e) => onAct([{ op: 'set', fields: { voice: { ...project.voice, on: e.target.checked } } }], 'Voice')} className="h-4 w-4 accent-accent" />Speak the lines</label>
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Voice name" value={project.voice.name} onChange={(e) => onAct([{ op: 'set', fields: { voice: { ...project.voice, name: e.target.value } } }], 'Voice')} className={`${FIELD} md:w-48`}>
            {VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <button type="button" onClick={() => void listen()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 md:min-h-8"><Play size={14} aria-hidden />Listen</button>
        </div>
        <label className="grid gap-1 text-xs text-ink-300"><span>Speed: {project.voice.rate} words a minute</span>
          <input type="range" min={120} max={220} step={5} value={project.voice.rate} onChange={(e) => onAct([{ op: 'set', fields: { voice: { ...project.voice, rate: Number(e.target.value) } } }], 'Voice speed')} className="h-11 accent-accent md:h-6" />
        </label>
        {voiceNote ? <p role="status" className="text-xs text-ink-400">{voiceNote}</p> : null}
      </section>

      <section aria-label="Music" className={SECTION}>
        <p className={LABEL}>Music</p>
        <p className="text-sm text-ink-300">{project.music.asset ? project.music.title || 'Music added' : 'No music'}</p>
        {project.music.asset ? <audio controls preload="none" src={assetUrl(filmId, project.music.asset)} aria-label="Hear the music" className="w-full" /> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" aria-expanded={moodsOpen} onClick={() => setMoodsOpen((open) => !open)} disabled={busy} className={BUTTON}>Change</button>
          <button type="button" onClick={() => void composeMusic({})} disabled={busy} className={BUTTON}>Another version</button>
          {project.music.asset ? <button type="button" onClick={() => void composeMusic({ off: true })} disabled={busy} className={BUTTON}>No music</button> : null}
          <label className={`${BUTTON} cursor-pointer`}>
            <Upload size={14} strokeWidth={1.8} aria-hidden />Add a sound file
            <input type="file" accept="audio/*" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const asset = await onUpload(f); onAct([{ op: 'set', fields: { music: { asset, title: f.name, level: project.music.level, made: null } } }], 'Music'); }} />
          </label>
        </div>
        {moodsOpen ? (
          <div role="group" aria-label="Mood" className="flex flex-wrap gap-2">
            {MOODS.map((m) => (
              <button key={m.id} type="button" aria-pressed={project.music.made?.mood === m.id} disabled={busy} onClick={() => { setMoodsOpen(false); void composeMusic({ mood: m.id }); }} className={BUTTON}>{m.label}</button>
            ))}
          </div>
        ) : null}
        {musicNote ? <p role="status" className="text-xs text-ink-400">{musicNote}</p> : null}
        <label className="grid gap-1 text-xs text-ink-300"><span>Music level under the voice: {Math.round(project.music.level * 100)}%</span>
          <input type="range" min={0} max={100} value={Math.round(project.music.level * 100)} onChange={(e) => onAct([{ op: 'set', fields: { music: { ...project.music, level: Number(e.target.value) / 100 } } }], 'Music level')} className="h-11 accent-accent md:h-6" />
        </label>
      </section>

      <section aria-label="Levels" className={SECTION}>
        <p className={LABEL}>Levels</p>
        <p className="text-xs text-ink-400">The middle is the sound the film has always had. Double click a slider to set it back.</p>
        {([
          { key: 'voice', label: 'Voice', value: project.voice.level ?? 1, set: (level: number) => ({ voice: { ...project.voice, level } }) },
          { key: 'under', label: 'Music under voice', value: project.music.under ?? 1, set: (under: number) => ({ music: { ...project.music, under } }) },
        ] as const).map((l) => (
          <label key={l.key} className="grid gap-1 text-xs text-ink-300" onDoubleClick={() => onAct([{ op: 'set', fields: l.set(1) }], 'Levels')}>
            <span>{l.label}: {Math.round(l.value * 100)}%</span>
            <input type="range" min={0} max={200} step={5} aria-label={`${l.label} level`} value={Math.round(l.value * 100)} onChange={(e) => onAct([{ op: 'set', fields: l.set(Number(e.target.value) / 100) }], 'Levels')} className="h-11 accent-accent md:h-6" />
          </label>
        ))}
      </section>

      <section aria-label="Captions" className={SECTION}>
        <p className={LABEL}>Captions</p>
        <label className={CHECK}><input type="checkbox" name="captions-on" checked={project.captions.on} onChange={(e) => onAct([{ op: 'set', fields: { captions: { ...project.captions, on: e.target.checked } } }], 'Captions')} className="h-4 w-4 accent-accent" />Show captions</label>
        <select aria-label="Caption style" value={project.captions.style} onChange={(e) => onAct([{ op: 'set', fields: { captions: { ...project.captions, style: e.target.value as 'plain' | 'bold' | 'karaoke' } } }], 'Captions')} className={`${FIELD} md:w-48`}>
          <option value="plain">Plain</option>
          <option value="bold">Bold</option>
          <option value="karaoke">Word by word</option>
        </select>
      </section>

      <section aria-label="Colours and font" className={SECTION}>
        <p className={LABEL}>Colours and font</p>
        <div className="flex flex-wrap gap-3">
          {(['ink', 'paper', 'accent'] as const).map((k) => (
            <label key={k} className="grid gap-1 text-xs text-ink-300">
              <span className="capitalize">{k}</span>
              <input type="color" value={project.brand[k]} onChange={(e) => onAct([{ op: 'set', fields: { brand: { ...project.brand, [k]: e.target.value } } }], 'Colours')} className="h-11 w-16 cursor-pointer rounded border border-ink-700 bg-transparent md:h-9" />
            </label>
          ))}
        </div>
        <select aria-label="Font" value={project.brand.font} onChange={(e) => onAct([{ op: 'set', fields: { brand: { ...project.brand, font: e.target.value as (typeof FONTS)[number] } } }], 'Font')} className={`${FIELD} md:w-56`}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      </section>
      {library ? <LibrarySection library={library} /> : null}
    </div>
  );
}
