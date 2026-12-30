'use client';
import { Copy, Download, ExternalLink, FileText, FolderOpen, MoreHorizontal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { PictureProgress } from '@/components/media/PictureProgress';
import type { JobView } from '@/lib/media/jobView';
import { kindOf, sizeOf, splitPages } from '@/lib/tic/fileShow';
import type { TicFile } from '@/lib/tic/types';
import { designHref, designIdFromPictureName } from '@/components/codesign/home/designLinks';

/** On the phone the page is served at /phone, and Tic's files come through the phone route. On the Mac they come from the Mac's route. */
const onPhone = (): boolean => typeof window !== 'undefined' && window.location.pathname.startsWith('/phone');
const routeOf = (): string => (onPhone() ? '/api/phone/tic/files' : '/api/tic/files');

/** The address the app loads a Tic file from. The server serves only files inside Tic's folder. */
export function ticFileUrl(file: Pick<TicFile, 'path'>, route: string = routeOf()): string {
  return `${route}?path=${encodeURIComponent(file.path)}`;
}

const GONE = 'This file is no longer in your Tic folder.';
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const isPicture = (file: Pick<TicFile, 'mime'>): boolean => PICTURE_TYPES.has(file.mime);

/**
 * One card per file a tool returned. A document's first-page picture is shown on its card, not as a file of its own. A picture
 * made by a job has its line under its card. A try again adds the next version to the same message: until its card arrives, its
 * own line sits under the others.
 */
export function FileCards({ files, onUse, onPictureChange, onPictureUse }: { files: TicFile[]; onUse?: (file: TicFile) => void; onPictureChange?: (job: JobView, file: File) => void; onPictureUse?: (job: JobView, file: File) => void }) {
  const { cards, pageOf } = splitPages(files);
  const [pending, setPending] = useState<string[]>([]);
  const waiting = pending.filter((id) => !files.some((file) => file.job === id));
  // A try again is a version of the picture it was made from: it joins that picture's group rather than making a card of its own.
  const byJob = new Map(files.flatMap((file) => (file.job ? [[file.job, file] as const] : [])));
  const rootOf = (file: TicFile): TicFile => {
    let current = file;
    const seen = new Set<string>();
    while (current.from && byJob.has(current.from) && !seen.has(current.from)) {
      seen.add(current.from);
      current = byJob.get(current.from)!;
    }
    return current;
  };
  const versions = new Map<TicFile, TicFile[]>();
  for (const file of cards) {
    if (!isPicture(file) || rootOf(file) === file) continue;
    const root = rootOf(file);
    versions.set(root, [...(versions.get(root) ?? []), file]);
  }
  return (
    <div className="mt-2 flex w-full max-w-[86%] flex-col gap-2">
      {cards.filter((file) => !(isPicture(file) && rootOf(file) !== file)).map((file) => (isPicture(file)
        ? <PictureGroup key={file.path} versions={[file, ...(versions.get(file) ?? [])]} onUse={onUse} onAgain={(id) => setPending((list) => [...list, id])} onPictureChange={onPictureChange} onPictureUse={onPictureUse} />
        : <DocumentCard key={file.path} file={file} page={pageOf.get(file.name)} onUse={onUse} />))}
      {waiting.map((id) => (
        <div key={id} className="rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
          <PictureProgress jobId={id} quietWhenGone followsAgain={false} onChangeIt={onPictureChange} onUse={onPictureUse} />
        </div>
      ))}
    </div>
  );
}

/** A picture and its earlier versions. The newest is large; an earlier one is a small choice that shows it large again. */
function PictureGroup({ versions, onUse, onAgain, onPictureChange, onPictureUse }: { versions: TicFile[]; onUse?: (file: TicFile) => void; onAgain?: (jobId: string) => void; onPictureChange?: (job: JobView, file: File) => void; onPictureUse?: (job: JobView, file: File) => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const shown = versions.find((file) => file.path === picked) ?? versions[versions.length - 1]!;
  const earlier = versions.filter((file) => file !== shown);
  return (
    <div className="flex w-fit max-w-full flex-col gap-2">
      {earlier.length ? (
        <ul aria-label="Earlier versions" className="flex flex-wrap gap-1">
          {earlier.map((file) => (
            <li key={file.path}>
              <button type="button" onClick={() => setPicked(file.path)} title={`Version ${versions.indexOf(file) + 1}`} aria-label={`Version ${versions.indexOf(file) + 1}`} className="block h-12 w-12 overflow-hidden rounded border border-ink-700 bg-ink-900 hover:ring-2 hover:ring-accent focus-visible:ring-2 focus-visible:ring-accent">
                {/* eslint-disable-next-line @next/next/no-img-element -- served by Tic's own route */}
                <img src={ticFileUrl(file)} alt="" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="rounded-lg ring-2 ring-accent" aria-current="true" title={`Version ${versions.indexOf(shown) + 1}`}>
        <PictureCard key={shown.path} file={shown} onUse={onUse} onAgain={onAgain} onPictureChange={onPictureChange} onPictureUse={onPictureUse} />
      </div>
    </div>
  );
}

function PictureCard({ file, onUse, onAgain, onPictureChange, onPictureUse }: { file: TicFile; onUse?: (file: TicFile) => void; onAgain?: (jobId: string) => void; onPictureChange?: (job: JobView, file: File) => void; onPictureUse?: (job: JobView, file: File) => void }) {
  const [big, setBig] = useState(false);
  const [gone, setGone] = useState(false);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const url = ticFileUrl(file);
  // A probe, as for documents: a picture that was moved or deleted says so, even when its error came before the page attached a handler.
  useEffect(() => {
    let live = true;
    fetch(`${url}&check=1`).then((res) => { if (live && res.status === 404) setGone(true); }, () => undefined);
    return () => { live = false; };
  }, [url]);
  const copy = async () => {
    try {
      const blob = await (await fetch(url)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  };
  const reveal = async () => {
    setNote(null);
    const res = await fetch('/api/tic/files/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: file.path, want: 'reveal' }) });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setNote(body?.error?.message ?? 'Mac could not show that file.');
    }
  };
  const designLink = designHref(designIdFromPictureName(file.name) ?? '');
  if (gone) return <p role="status" className="rounded-lg border border-ink-700 px-3 py-2 text-[12px] text-ink-400">{GONE}</p>;
  // The same size as the row's Change it and Try again: 44 px to touch on a phone.
  const action = 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded px-2 text-[13px] hover:bg-raised md:min-h-9 md:min-w-0';
  return (
    <figure className="flex w-fit min-w-[15rem] max-w-full flex-col gap-1 md:min-w-[25rem]">
      <button type="button" onClick={() => setBig(true)} aria-label={`Enlarge ${file.name}`} className="block w-full overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
        {/* eslint-disable-next-line @next/next/no-img-element -- served by Tic's own route, not an optimised asset */}
        <img src={url} alt={file.name} onError={() => setGone(true)} className="mx-auto block h-auto max-h-72 max-w-full" />
      </button>
      <div className="flex w-0 min-w-full flex-wrap items-center gap-1 text-[13px] text-ink-400">
        {file.job ? <PictureProgress variant="row" jobId={file.job} quietWhenGone followsAgain={false} onAgainStarted={(job) => onAgain?.(job.id)} onChangeIt={onPictureChange} onUse={onPictureUse} /> : null}
        {designLink ? <a href={designLink} className={action}><ExternalLink size={16} aria-hidden />Open design</a> : null}
        <a href={url} download={file.name} className={action}><Download size={16} aria-hidden /><span className="sr-only md:not-sr-only">Save</span></a>
        <button type="button" aria-expanded={more} onClick={() => setMore((open) => !open)} className={action}><MoreHorizontal size={16} aria-hidden /><span className="sr-only md:not-sr-only">More</span></button>
      </div>
      {more ? (
        <ul aria-label="More actions" className="flex flex-col items-start gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1 text-[13px]">
          <li><button type="button" onClick={copy} className={action}><Copy size={14} aria-hidden />{copied === 'done' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy'}</button></li>
          {onUse ? <li><button type="button" onClick={() => onUse(file)} className={action}>Use in a message</button></li> : null}
          {!onPhone() ? <li><button type="button" onClick={reveal} className={action}><FolderOpen size={14} aria-hidden />Show in Finder</button></li> : null}
        </ul>
      ) : null}
      {note ? <p role="status" className="text-[12px] text-danger">{note}</p> : null}
      {big && (
        <Dialog title={file.name} onClose={() => setBig(false)} width={1100}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={file.name} className="mx-auto max-h-[80vh] max-w-full object-contain" />
        </Dialog>
      )}
    </figure>
  );
}

function DocumentCard({ file, page, onUse }: { file: TicFile; page?: TicFile; onUse?: (file: TicFile) => void }) {
  const url = ticFileUrl(file);
  const phone = onPhone();
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // A probe, not the file: a card that points at a file that was moved or deleted says so.
  useEffect(() => {
    let live = true;
    fetch(`${url}&check=1`).then((res) => { if (live && res.status === 404) setGone(true); }, () => undefined);
    return () => { live = false; };
  }, [url]);
  const open = async () => {
    setNote(null);
    const res = await fetch('/api/tic/files/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: file.path, want: 'open' }) });
    if (res.ok) {
      const body = (await res.json().catch(() => null)) as { action?: string } | null;
      setNote(body?.action === 'reveal' ? 'Shown in Finder: this kind of file is not opened.' : null);
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      setNote(body?.error?.message ?? 'Mac could not open that file.');
      if (res.status === 404) setGone(true);
    }
  };
  if (gone) return <p role="status" className="rounded-lg border border-ink-700 px-3 py-2 text-[12px] text-ink-400">{GONE}</p>;
  const size = sizeOf(file.size);
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-900">
      {page && (
        // eslint-disable-next-line @next/next/no-img-element -- the first-page picture, served by Tic's own route
        <img src={ticFileUrl(page)} alt={`First page of ${file.name}`} className="max-h-60 w-full rounded-t-lg object-contain" />
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <FileText size={22} aria-hidden className="shrink-0 text-ink-400" />
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate text-[13px] text-ink-100">{file.name}</p>
          <p className="text-[12px] text-ink-400">{[kindOf(file.mime, file.name), size].filter(Boolean).join(', ')}</p>
        </div>
        {!phone && (
          <button type="button" onClick={open} className="inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[12px] hover:bg-raised"><ExternalLink size={13} aria-hidden />Open</button>
        )}
        {onUse && <button type="button" onClick={() => onUse(file)} className="whitespace-nowrap rounded px-2 py-1 text-[12px] hover:bg-raised">Use in a message</button>}
        <a href={url} download={file.name} className="inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[12px] hover:bg-raised"><Download size={13} aria-hidden />Save</a>
      </div>
      {note && <p role="status" className="px-3 pb-2 text-[12px] text-ink-400">{note}</p>}
    </div>
  );
}
