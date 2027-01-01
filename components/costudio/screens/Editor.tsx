'use client';

import Link from 'next/link';
import { ArrowLeft, ChevronDown, Download, ImagePlus, Info, Redo2, Scissors, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Format, Job, Op, Shot, Take } from '@/lib/costudio/types';
import { IconButton } from '@/components/ui/Button';
import { Dialog } from '@/components/ui';
import { assetUrl, environment, exportFilm, makePicture, revealFile, stopJob, uploadAsset } from '../api';
import { exportFileName } from '../model/fileName';
import { lineNeedFor, useSpokenState } from '../client/plan';
import { useFilm, type Sync } from '../client/useFilm';
import { useClipSetup } from '../client/useClipSetup';
import { useFocusReturn } from '../client/focusReturn';
import { markOwnRequest, markServerWork } from '../client/ownRequests';
import { useLibrary } from '../client/useLibrary';
import type { LibraryItem } from '../api';
import { Player } from '../player/Player';
import { shortcutFor } from '../model/shortcuts';
import { momentAtPlayhead, splitAtPlayhead } from '../model/split';
import { CommitText } from './Commit';
import { useTurn } from '../client/turns';
import { Chat } from './Chat';
import { Export } from './Export';
import { FilmSettings } from './FilmSettings';
import { ShotDetails } from './ShotDetails';
import { Storyboard } from './Storyboard';
import { Timeline } from './Timeline';

/** How often a picture that could not be asked for is asked again. */
const PICTURE_RETRY_MS = 3000;

/** Rounds to a tenth of a second, as the engine's seconds are. */
const round1 = (n: number) => Math.round(n * 10) / 10;

const SYNC_LINE: Record<Sync, string> = {
  loading: 'Loading…',
  ready: 'Saved',
  saving: 'Saving…',
  offline: 'Offline. Changes wait here and are sent when the connection returns.',
  missing: 'This film is gone',
};

/** Phone width: one shot at a time, the player on top, details as a sheet, chat and film settings as tabs. */
const PHONE = '(max-width: 767px)';
/** A tablet or a half-width window: three columns leave the film the narrowest one, so the chat is a tab beside the shot and the film. */
const NARROW = '(max-width: 1023px)';

function useMatches(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const q = window.matchMedia(query);
    const update = () => setMatches(q.matches);
    update();
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/** The film editor: chat on the left (a tab on the right in a narrow window), the storyboard and player in the middle with the timeline under them, the selected shot and film settings on the right. */
export function Editor({ id }: { id: string }) {
  const film = useFilm(id);
  const { project } = film;
  const clip = useClipSetup(id);
  // Bumped when a spoken line's real length is known, so the plan (and the shots' places in it) use the real length.
  const [spokenRev, setSpokenRev] = useState(0);
  const [newShotId, setNewShotId] = useState<string | null>(null);
  const { plan, spoken } = useSpokenState(id, project, spokenRev);
  const phone = useMatches(PHONE);
  const narrow = useMatches(NARROW);
  // A turn of this window, or (told by the chat) one that another window or a reload left running.
  const turn = useTurn(id);
  const [agentRunning, setAgentRunning] = useState(false);
  const [pickedId, setSelectedId] = useState<string | null>(null);
  const [format, setFormat] = useState<Format | null>(null);
  const [panel, setPanel] = useState<'shot' | 'film' | 'chat'>('shot');
  const [phoneTab, setPhoneTab] = useState<'shots' | 'film' | 'chat'>('shots');
  const [sheet, setSheet] = useState(false);
  const [exporting, setExporting] = useState(false);
  const rememberExportOpener = useFocusReturn(exporting);
  const rememberSheetOpener = useFocusReturn(sheet);
  const [exportIds, setExportIds] = useState<string[]>([]);
  const [ffmpeg, setFfmpeg] = useState<{ ok: boolean; command: string; finder: boolean }>({ ok: true, command: 'brew install ffmpeg', finder: true });
  const [playhead, setPlayhead] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const library = useLibrary();

  useEffect(() => {
    document.title = `${project?.title ?? 'Film'} · Costudio · Codoptic`;
  }, [project?.title]);


  const shots = useMemo(() => project?.shots ?? [], [project?.shots]);
  // The shot shown is the one picked, or the first when none is picked or the picked one is gone.
  const selectedId = shots.some((s) => s.id === pickedId) ? pickedId : (shots[0]?.id ?? null);
  const shotIndex = shots.findIndex((s) => s.id === selectedId);
  const selectedIndex = Math.max(0, shotIndex);
  const selected: Shot | null = shotIndex >= 0 ? shots[shotIndex]! : null;
  const currentFormat: Format = format ?? project?.formats[0] ?? '16:9';

  const onSelectIndex = useCallback((i: number) => {
    const shot = shots[i];
    if (shot) setSelectedId(shot.id);
  }, [shots]);

  // The split at the playhead: the button and S. When it cannot split, it says why, and does nothing.
  const split = splitAtPlayhead(shots, plan, playhead);
  const moment = momentAtPlayhead(shots, plan, playhead);
  const splitHere = useCallback(() => {
    if (!split.ok) return setNote(split.reason);
    film.act([{ op: 'split_shot', id: split.shotId, at: split.at }], 'Split a shot');
  }, [split, film]);

  // Take back, put back and split are the same keys everywhere on the screen, even while a box has the focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, targetTag: (e.target as HTMLElement | null)?.tagName ?? '', editable: (e.target as HTMLElement | null)?.isContentEditable });
      if (action === 'undo') {
        e.preventDefault();
        film.undo();
      } else if (action === 'redo') {
        e.preventDefault();
        film.redo();
      } else if (action === 'split') {
        e.preventDefault();
        splitHere();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [film, splitHere]);

  /** A trim of a shot's start or end: the engine checks the change, so a line is never cut and a clip never runs past its end. */
  const trimShot = (shotId: string, change: { from: number; seconds: number }) => {
    film.act([{ op: 'trim_shot', id: shotId, from: change.from, to: round1(change.from + change.seconds) }], 'Trim a shot');
  };

  /** Uses a library entry in the selected shot: the entry's picture is copied into the film, and the shot uses it, as one change. */
  const placeLibraryInShot = (item: LibraryItem) => {
    if (selected) film.place(item.id, selected.id);
  };

  /** A new shot has only a name. It is chosen at once, so its words can be written beside it. */
  const addShot = () => {
    const shotId = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (film.act([{ op: 'add_shot', shot: { id: shotId, name: 'New shot' } }], 'Add a shot')) {
      setSelectedId(shotId);
      setNewShotId(shotId);
      // On a phone the shot's details are in a sheet: the new shot opens it, so its words box can take the keyboard.
      if (phone) setSheet(true);
    }
  };



  const setShot = (fields: Partial<Shot>, label = 'Change shot') => {
    if (!selected) return;
    film.act([{ op: 'set_shot', id: selected.id, fields }], label);
  };

  /** Shots whose picture could not be asked for because the app did not answer. They are asked again when the page is seen or the app answers. */
  const pictureWaiting = useRef(new Set<string>());
  const pictureFor = async (shotId: string) => {
    const requestId = `picture-${Date.now().toString(36)}`;
    markServerWork(requestId);
    let r: { ok: boolean; detail?: string };
    try {
      r = await makePicture(id, shotId, requestId);
    } catch {
      pictureWaiting.current.add(shotId);
      setNote('The app did not answer, so the picture was not started. It is asked for again when the app answers.');
      return;
    }
    pictureWaiting.current.delete(shotId);
    if (!r.ok) setNote(r.detail ?? 'Could not start the picture.');
  };
  const pictureAgain = useRef<(shotId: string) => Promise<void>>(async () => {});
  useEffect(() => {
    pictureAgain.current = pictureFor;
  });
  useEffect(() => {
    const again = () => {
      for (const shotId of [...pictureWaiting.current]) void pictureAgain.current(shotId);
    };
    const timer = setInterval(() => {
      if (pictureWaiting.current.size > 0) again();
    }, PICTURE_RETRY_MS);
    const seen = () => {
      if (document.visibilityState === 'visible') again();
    };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', seen);
    };
  }, []);

  const uploadPicture = async (file: File) => {
    if (!selected) return;
    const { asset } = await uploadAsset(id, file);
    const take: Take = { id: `u${Date.now().toString(36)}`, kind: 'still', asset, mime: file.type || 'image/png', width: 1920, height: 1080, by: 'upload', prompt: selected.picture, costCents: 0, at: Date.now() };
    film.act([{ op: 'add_take', shot: selected.id, take, use: true }], 'Upload a picture');
  };

  /** Checks this Mac each time the export opens, so a missing ffmpeg is seen when the person tries, not only on load. */
  const openExport = () => {
    rememberExportOpener();
    setExporting(true);
    void environment().then((e) => setFfmpeg({ ok: e.ffmpeg, command: e.ffmpegCommand, finder: e.finder })).catch(() => {});
  };

  const startExport = async (choice: { formats: Format[]; draft: boolean }) => {
    const requestId = `export-${Date.now().toString(36)}`;
    markServerWork(requestId);
    const r = await exportFilm(id, { ...choice, requestId });
    if (r.error) setNote(r.error);
    setExportIds(r.jobs.map((j) => j.id));
    film.setJobs((prev: Job[]) => [...prev.filter((j) => !r.jobs.some((n) => n.id === j.id)), ...r.jobs]);
  };

  /** Makes a picture for each shot that has none, one after another. */
  const makeMissingPictures = async () => {
    for (const shot of shots.filter((x) => !x.still)) await pictureFor(shot.id);
  };

  /** Saves a finished film under a sensible name: the browser downloads it from the film's own address. */
  const saveJob = (job: Job) => {
    if (!job.result || !project) return;
    const link = document.createElement('a');
    link.href = assetUrl(id, job.result.asset);
    link.download = exportFileName(project.title, { format: job.format ?? project.formats[0] ?? '16:9', draft: !!job.draft });
    link.click();
  };

  const showJobInFinder = async (job: Job) => {
    if (!job.result) return;
    const r = await revealFile(id, job.result.asset);
    if (!r.ok) setNote(r.error ?? 'Finder could not show it.');
  };

  const stopExportJob = async (job: Job) => {
    await stopJob(id, job.id);
  };

  // A film export still running (after a reload, say) is shown until it ends, not only the ones this window started.
  const exportJobs = film.jobs.filter((j) => j.kind === 'film' && (exportIds.includes(j.id) || j.state === 'running' || j.state === 'waiting'));
  const runningExports = exportJobs.filter((j) => j.state === 'running' || j.state === 'waiting').length;
  // The latest film that was finished, from any export of this film, and whether the film has changed since it was made.
  const finishedFilms = film.jobs.filter((j) => j.kind === 'film' && j.state === 'done' && j.result).sort((a, b) => (b.endedAt ?? b.at) - (a.endedAt ?? a.at));
  const latestFilm = finishedFilms[0] ? { job: finishedFilms[0], changed: !!project && project.updatedAt > (finishedFilms[0].endedAt ?? finishedFilms[0].at) } : null;
  const missingPictures = shots.filter((x) => !x.still).map((x) => ({ id: x.id, name: x.name }));
  const planning = !!project && project.shots.length === 0 && (turn.running || agentRunning);

  if (film.sync === 'missing') {
    return (
      <main className="grid flex-1 place-items-center gap-3 p-8 text-center">
        <p className="text-sm text-ink-300">This film is gone. It may have been moved to the trash.</p>
        <Link href="/costudio" className="inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-4 text-sm text-ink-100">Back to your films</Link>
      </main>
    );
  }
  if (!project) {
    return <main className="grid flex-1 place-items-center p-8"><p role="status" className="text-sm text-ink-400">Loading the film…</p></main>;
  }

  const header = (
    <header className="flex min-w-0 items-center gap-2 border-b border-ink-800 px-3 py-2">
      <Link href="/costudio" aria-label="All films" title="All films" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 md:h-8 md:w-8">
        <ArrowLeft size={18} strokeWidth={1.8} aria-hidden />
      </Link>
      <div className="min-w-0 flex-1">
        <CommitText bare label="Film title" value={project.title} onCommit={(title) => film.act([{ op: 'set', fields: { title } }], 'Rename the film')} className="text-sm font-semibold" />
      </div>
      <span role="status" aria-live="polite" className={`hidden shrink-0 text-xs sm:inline ${film.sync === 'offline' ? 'text-accent-warm' : 'text-ink-400'}`}>
        {SYNC_LINE[film.sync]}
      </span>
      <IconButton icon={ImagePlus} label="Use this moment as the start picture" tip={moment.ok ? 'Use this moment as the start picture' : moment.reason} size="sm" disabled={!moment.ok} onClick={() => moment.ok && film.act([{ op: 'set_poster', shot: moment.shotId, at: moment.at }], 'Start picture')} />
      <IconButton icon={Scissors} label="Split at playhead" tip={split.ok ? 'Split at playhead' : split.reason} shortcut="S" size="sm" disabled={!split.ok} onClick={splitHere} />
      <IconButton icon={Undo2} label="Take back" tip="Take back (⌘Z)" size="sm" disabled={!film.canUndo} onClick={film.undo} />
      <IconButton icon={Redo2} label="Put back" tip="Put back (⇧⌘Z)" size="sm" disabled={!film.canRedo} onClick={film.redo} />
      {runningExports > 0 ? <span role="status" className="text-xs text-ink-300">Exporting {runningExports === 1 ? 'a film' : `${runningExports} films`}…</span> : null}
      <button type="button" onClick={openExport} disabled={shots.length === 0} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg bg-accent px-3 text-sm font-medium text-ink-950 disabled:opacity-40 md:min-h-8">
        <Download size={16} strokeWidth={1.8} aria-hidden />Export
      </button>
    </header>
  );

  const banner = (
    <>
      {film.sync === 'offline' ? <p role="status" className="border-b border-ink-800 bg-ink-900 px-3 py-1.5 text-xs text-accent-warm sm:hidden">{SYNC_LINE.offline}</p> : null}
      {film.notice ? (
        <p role="status" className="flex items-start gap-2 border-b border-ink-800 bg-ink-900 px-3 py-1.5 text-xs text-ink-200">
          <Info size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">{film.notice}</span>
          <button type="button" onClick={film.clearNotice} className="min-h-11 shrink-0 px-2 text-ink-400 hover:text-ink-100 md:min-h-6">Dismiss</button>
        </p>
      ) : null}
      {note ? <p role="status" className="border-b border-ink-800 bg-ink-900 px-3 py-1.5 text-xs text-ink-200">{note}</p> : null}
      {planning ? <p role="status" className="border-b border-ink-800 bg-ink-900 px-3 py-1.5 text-xs text-ink-300">Planning the shots. They appear here one by one.</p> : null}
    </>
  );

  const details = selected ? (
    <ShotDetails
      filmId={id}
      shot={selected}
      number={shotIndex + 1}
      plan={plan}
      jobs={film.jobs}
      onSet={(fields) => setShot(fields)}
      onTrim={(change) => selected && trimShot(selected.id, change)}
      focusLine={selected ? newShotId === selected.id : false}
      onFocusedLine={() => setNewShotId(null)}
      trimNeed={selected ? lineNeedFor(project, spoken, selected) : null}
      onMakePicture={() => void pictureFor(selected.id)}
      onUseTake={(take, kind) => film.act([{ op: 'use_take', shot: selected.id, take, kind }], kind === 'clip' ? 'Use a clip' : 'Use a picture')}
      onUseStill={(stillId) => film.act([{ op: 'use_take', shot: selected.id, take: stillId, kind: 'still' }, { op: 'use_take', shot: selected.id, take: null, kind: 'clip' }], 'Use the still')}
      onUpload={(file) => void uploadPicture(file)}
      clip={clip}
      onStopJob={(jobId) => void stopJob(id, jobId)}
      library={library}
      onUseLibrary={placeLibraryInShot}
      saving={film.sync === 'saving'}
      references={project.references}
    />
  ) : (
    <p className="text-sm text-ink-400">Choose a shot to see its words, picture and camera.</p>
  );

  const storyboard = (
    <Storyboard
      filmId={id}
      shots={shots}
      jobs={film.jobs}
      selectedId={selectedId}
      phone={phone}
      onSelect={setSelectedId}
      onMove={(shotId, to) => film.act([{ op: 'move_shot', id: shotId, to: to + 1 }], 'Move a shot')}
      onMakePicture={(shotId) => void pictureFor(shotId)}
      onRemove={(shotId) => film.act([{ op: 'remove_shot', id: shotId }], 'Remove a shot')}
      onDuplicate={(shotId) => film.act([{ op: 'duplicate_shot', id: shotId }], 'Duplicate a shot')}
      onAdd={addShot}
      onStopJob={(jobId) => void stopJob(id, jobId)}
    />
  );

  const player = (
    <Player project={project} plan={plan} format={currentFormat} onFormat={setFormat} selectedIndex={selectedIndex} onSelectIndex={onSelectIndex} onTime={setPlayhead} onVoiceReady={() => setSpokenRev((n) => n + 1)} phone={phone} />
  );

  // The length each line needs: the real spoken length once the voice has made it, the estimate before that. The ends stop there.
  const timeline = (
    <Timeline shots={shots} selectedId={selectedId} music={project.music.asset ? project.music.title || 'Music' : null} voiceOn={project.voice.on} playhead={playhead} onSelect={setSelectedId} onTrim={trimShot} needFor={(shot) => lineNeedFor(project, spoken, shot)} />
  );

  const settings = <FilmSettings filmId={id} project={project} onAct={(ops, label) => film.act(ops, label)} onUpload={async (f) => (await uploadAsset(id, f)).asset} library={library} />;

  const dialogs = (
    <>
      {exporting ? (
        <Export
          filmId={id}
          missing={missingPictures}
          onMakeMissing={() => void makeMissingPictures()}
          onStop={(j) => void stopExportJob(j)}
          formats={project.formats}
          title={project.title}
          jobs={exportJobs}
          ffmpeg={ffmpeg.ok}
          ffmpegCommand={ffmpeg.command}
          finder={ffmpeg.finder}
          onClose={() => setExporting(false)}
          onStart={(c) => void startExport(c)}
          onShowFinder={(j) => void showJobInFinder(j)}
          onSave={saveJob}
          latest={latestFilm}
        />
      ) : null}
      {sheet && selected && phone ? (
        <Dialog title={`Shot ${shotIndex + 1}: ${selected.name}`} onClose={() => setSheet(false)} width={480}>{details}</Dialog>
      ) : null}
    </>
  );

  if (phone) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        {banner}
        <div className="sticky top-0 z-10 bg-ink-950 px-3 pt-2">{player}</div>
        <div role="tablist" aria-label="Film sections" className="flex border-b border-ink-800 px-2">
          {(['shots', 'film', 'chat'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={phoneTab === t} type="button" onClick={() => setPhoneTab(t)} className={`min-h-11 flex-1 text-sm ${phoneTab === t ? 'border-b-2 border-accent text-ink-100' : 'text-ink-400'}`}>
              {t === 'shots' ? 'Shots' : t === 'film' ? 'Film' : 'Chat'}
            </button>
          ))}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          {phoneTab === 'shots' ? (
            <>
              {storyboard}
              {selected ? <button type="button" onClick={() => { rememberSheetOpener(); setSheet(true); }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-ink-600 text-sm text-ink-100"><ChevronDown size={16} aria-hidden />Details for shot {shotIndex + 1}</button> : null}
              {timeline}
            </>
          ) : null}
          {phoneTab === 'film' ? settings : null}
          {phoneTab === 'chat' ? <div className="flex min-h-[50vh] flex-1"><Chat filmId={id} onRunning={setAgentRunning} /></div> : null}
        </div>
        {dialogs}
      </div>
    );
  }

  // The chat keeps its place in the page at every width, so a window made narrower never loses a message half written. In a narrow
  // window it lies over the right column, under the tabs (both are 9 units high), and shows when its tab is chosen.
  const shownPanel = narrow || panel !== 'chat' ? panel : 'shot';
  const chatPlace = narrow ? `col-start-2 row-start-1 mt-9 border-l ${shownPanel === 'chat' ? '' : 'hidden'}` : 'border-r';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      {banner}
      <div className={`grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-0 ${narrow ? 'grid-cols-[minmax(0,1fr)_280px]' : 'grid-cols-[220px_minmax(0,1fr)_280px] xl:grid-cols-[280px_minmax(0,1fr)_340px]'}`}>
        <aside aria-label="Chat" className={`flex min-h-0 flex-col gap-3 overflow-hidden border-ink-800 p-3 ${chatPlace}`}>
          <Chat filmId={id} onRunning={setAgentRunning} />
        </aside>
        <section aria-label="Storyboard and player" className={`flex min-h-0 flex-col gap-3 overflow-hidden p-3 ${narrow ? 'col-start-1 row-start-1' : ''}`}>
          {player}
          <div className="min-h-0 flex-1 overflow-y-auto">{storyboard}</div>
          {timeline}
        </section>
        <aside aria-label="Details and film settings" className={`flex min-h-0 flex-col overflow-hidden border-l border-ink-800 ${narrow ? 'col-start-2 row-start-1' : ''}`}>
          <div role="tablist" aria-label={narrow ? 'Details, film or chat' : 'Details or film'} className="flex h-9 shrink-0 border-b border-ink-800 px-2">
            {(narrow ? (['shot', 'film', 'chat'] as const) : (['shot', 'film'] as const)).map((t) => (
              <button key={t} role="tab" aria-selected={shownPanel === t} type="button" onClick={() => setPanel(t)} className={`h-9 px-3 text-sm ${shownPanel === t ? 'border-b-2 border-accent text-ink-100' : 'text-ink-400'}`}>
                {t === 'shot' ? 'Shot' : t === 'film' ? 'Film' : 'Chat'}
              </button>
            ))}
          </div>
          {shownPanel === 'chat' ? null : <div className="min-h-0 flex-1 overflow-y-auto p-4">{shownPanel === 'shot' ? details : settings}</div>}
        </aside>
      </div>
      {dialogs}
    </div>
  );
}

