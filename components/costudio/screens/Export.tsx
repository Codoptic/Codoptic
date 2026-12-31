'use client';

import { Copy, Download, FolderOpen, Check, Square, ImagePlus } from 'lucide-react';
import { useState } from 'react';
import { FORMAT_SIZE, type Format, type Job } from '@/lib/costudio/types';
import { Dialog } from '@/components/ui';
import { formatLabel } from '../model/format';
import { assetUrl } from '../api';

export interface ExportProps {
  filmId: string;
  formats: Format[];
  title: string;
  jobs: Job[];
  ffmpeg: boolean;
  ffmpegCommand: string;
  finder: boolean;
  /** The shots that have no picture yet, by name. The film cannot be exported until each has one. */
  missing: Array<{ id: string; name: string }>;
  onClose: () => void;
  onStart: (choice: { formats: Format[]; draft: boolean }) => void;
  onStop: (job: Job) => void;
  onMakeMissing: () => void;
  onShowFinder: (job: Job) => void;
  onSave: (job: Job) => void;
  /** The latest finished film of this project, if any, and whether the film has changed since it was made. */
  latest?: { job: Job; changed: boolean } | null;
}

/** When a finished film was made, in the person's words: "31 Dec, 1:33 pm". */
function madeWhen(job: Job): string {
  return new Date(job.endedAt ?? job.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** The label of the start button when a picture is missing: which shot, in the person's words. */
function missingLabel(missing: Array<{ name: string }>): string {
  if (missing.length === 1) return `${missing[0]!.name} has no picture`;
  return `${missing.length} shots have no picture`;
}

/** Export: choose shapes and a draft or the full film, then see each shape's progress, play it, and Save, Show in Finder or Stop. */
export function Export({ filmId, formats, title, jobs, ffmpeg, ffmpegCommand, finder, missing, onClose, onStart, onStop, onMakeMissing, onShowFinder, onSave, latest }: ExportProps) {
  const [chosen, setChosen] = useState<Format[]>(formats);
  const [draft, setDraft] = useState(false);
  const [copied, setCopied] = useState(false);
  const running = jobs.some((j) => j.state === 'running' || j.state === 'waiting');
  const done = jobs.filter((j) => j.state === 'done');
  const canStart = ffmpeg && chosen.length > 0 && !running && missing.length === 0;

  const copyCommand = async () => {
    await navigator.clipboard?.writeText(ffmpegCommand).catch(() => {});
    setCopied(true);
  };

  return (
    <Dialog
      title="Export the film"
      description={title}
      onClose={onClose}
      width={560}
      actions={
        <button type="button" disabled={!canStart} onClick={() => onStart({ formats: formats.filter((f) => chosen.includes(f)), draft })} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-accent px-5 text-sm font-medium text-ink-950 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          {missing.length > 0 ? missingLabel(missing) : 'Start export'}
        </button>
      }
    >
      <div className="grid gap-5">
        {!ffmpeg ? (
          <div role="alert" className="grid gap-2 rounded-lg border border-accent-warm/50 p-3 text-sm text-ink-200">
            <p>Export needs ffmpeg on this Mac. Run this one command in Terminal, then open this again:</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-ink-900 px-2 py-1 font-mono text-sm text-ink-100">{ffmpegCommand}</code>
              <button type="button" onClick={() => void copyCommand()} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8">
                {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}{copied ? 'Copied' : 'Copy command'}
              </button>
            </div>
          </div>
        ) : null}

        {missing.length > 0 ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent-warm/50 p-3 text-sm text-ink-200">
            <p>{missing.map((m) => m.name).join(', ')} {missing.length === 1 ? 'has' : 'have'} no picture yet. The film needs one for every shot.</p>
            <button type="button" onClick={onMakeMissing} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm text-ink-100 md:min-h-8"><ImagePlus size={14} aria-hidden />Make the missing pictures</button>
          </div>
        ) : null}

        {latest && latest.job.result && !jobs.some((j) => j.id === latest.job.id) ? (
          <section aria-label="Latest finished film" className="grid gap-2 rounded-lg border border-ink-700 p-3 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-ink-100">Latest film{latest.job.format ? `, ${formatLabel(latest.job.format)}` : ''}</span>
              <span className="text-xs text-ink-400">Made {madeWhen(latest.job)}{latest.job.draft ? ', draft' : ', full size'}</span>
            </div>
            {latest.changed ? <p role="status" className="text-xs text-accent-warm">The film has changed since it was made. Export again to see the changes.</p> : null}
            <video aria-label="Latest finished film" controls playsInline preload="metadata" src={assetUrl(filmId, latest.job.result.asset)} className="w-full rounded-lg bg-black" />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => onSave(latest.job)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8"><Download size={14} aria-hidden />Save</button>
              {finder ? <button type="button" onClick={() => onShowFinder(latest.job)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8"><FolderOpen size={14} aria-hidden />Show in Finder</button> : null}
            </div>
          </section>
        ) : null}

        <fieldset className="grid gap-2">
          <legend className="mb-1 text-xs text-ink-400">Shapes</legend>
          <div className="flex flex-wrap gap-2">
            {formats.map((f) => (
              <label key={f} className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${chosen.includes(f) ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300'}`}>
                <input type="checkbox" name="export-shape" value={f} checked={chosen.includes(f)} onChange={() => setChosen((c) => (c.includes(f) ? c.filter((x) => x !== f) : [...c, f]))} className="sr-only" />
                {formatLabel(f)}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="grid gap-2">
          <legend className="mb-1 text-xs text-ink-400">Quality</legend>
          <div className="flex flex-wrap gap-2">
            <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${draft ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300'}`}>
              <input type="radio" name="export-quality" value="draft" checked={draft} onChange={() => setDraft(true)} className="sr-only" />
              Draft: half size, quick
            </label>
            <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-sm focus-within:outline focus-within:outline-2 focus-within:outline-accent ${!draft ? 'border-accent bg-accent/15 text-ink-100' : 'border-ink-700 text-ink-300'}`}>
              <input type="radio" name="export-quality" value="full" checked={!draft} onChange={() => setDraft(false)} className="sr-only" />
              Full size
            </label>
          </div>
        </fieldset>

        {jobs.length > 0 ? (
          <ul aria-label="Export progress" className="grid gap-2">
            {jobs.map((j) => (
              <li key={j.id} className="grid gap-1 rounded-lg border border-ink-700 p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ink-100">{j.format ? formatLabel(j.format) : 'Film'}</span>
                  <span className={j.state === 'failed' ? 'text-red-300' : 'text-ink-300'}>{j.says}</span>
                </div>
                {j.state === 'running' || j.state === 'waiting' ? (
                  <>
                    <div className="h-1 rounded bg-ink-800" role="progressbar" aria-label={`${j.format ?? 'Film'} progress`} aria-valuenow={Math.round((j.progress ?? 0) * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <div className="h-full rounded bg-accent" style={{ width: `${Math.round((j.progress ?? 0.05) * 100)}%` }} />
                    </div>
                    <div>
                      <button type="button" aria-label={`Stop ${j.format ?? 'film'} export`} onClick={() => onStop(j)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8"><Square size={12} aria-hidden />Stop</button>
                    </div>
                  </>
                ) : null}
                {j.state === 'done' && j.result && j.format ? (
                  <p className="text-xs text-ink-400">Checked: {FORMAT_SIZE[j.format].width / (j.draft ? 2 : 1)} × {FORMAT_SIZE[j.format].height / (j.draft ? 2 : 1)} ({j.format}), {j.result.seconds} seconds, with sound.</p>
                ) : null}
                {j.state === 'done' && j.result ? (
                  <>
                    <video aria-label={`${j.format ? formatLabel(j.format) : 'Film'} finished film`} controls playsInline preload="metadata" src={assetUrl(filmId, j.result.asset)} className="w-full rounded-lg bg-black" />
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => onSave(j)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8"><Download size={14} aria-hidden />Save</button>
                      {finder ? <button type="button" onClick={() => onShowFinder(j)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-ink-600 px-3 text-sm md:min-h-8"><FolderOpen size={14} aria-hidden />Show in Finder</button> : null}
                    </div>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {done.length > 0 && running ? <p className="text-xs text-ink-400">{done.length} of {jobs.length} ready.</p> : null}
      </div>
    </Dialog>
  );
}
