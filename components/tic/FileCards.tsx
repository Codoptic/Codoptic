'use client';
import { Copy, Download, ExternalLink, FileText, Maximize2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { PictureProgress } from '@/components/media/PictureProgress';
import type { JobView } from '@/lib/media/jobView';
import { kindOf, sizeOf, splitPages } from '@/lib/tic/fileShow';
import type { TicFile } from '@/lib/tic/types';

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
  return (
    <div className="mt-2 flex w-full max-w-[86%] flex-col gap-2">
      {cards.map((file) => (isPicture(file)
        ? <PictureCard key={file.path} file={file} onUse={onUse} onAgain={(id) => setPending((list) => [...list, id])} onPictureChange={onPictureChange} onPictureUse={onPictureUse} />
        : <DocumentCard key={file.path} file={file} page={pageOf.get(file.name)} onUse={onUse} />))}
      {waiting.map((id) => (
        <div key={id} className="rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
          <PictureProgress jobId={id} quietWhenGone followsAgain={false} onChangeIt={onPictureChange} onUse={onPictureUse} />
        </div>
      ))}
    </div>
  );
}

function PictureCard({ file, onUse, onAgain, onPictureChange, onPictureUse }: { file: TicFile; onUse?: (file: TicFile) => void; onAgain?: (jobId: string) => void; onPictureChange?: (job: JobView, file: File) => void; onPictureUse?: (job: JobView, file: File) => void }) {
  const [big, setBig] = useState(false);
  const [gone, setGone] = useState(false);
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
  if (gone) return <p role="status" className="rounded-lg border border-ink-700 px-3 py-2 text-[12px] text-ink-400">{GONE}</p>;
  return (
    <figure className="overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
      <button type="button" onClick={() => setBig(true)} aria-label={`Enlarge ${file.name}`} className="block w-full">
        {/* eslint-disable-next-line @next/next/no-img-element -- served by Tic's own route, not an optimised asset */}
        <img src={url} alt={file.name} onError={() => setGone(true)} className="max-h-72 w-full object-contain" />
      </button>
      <figcaption className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px] text-ink-400">
        <span className="min-w-[8rem] flex-1 truncate">{file.name}</span>
        <button type="button" onClick={() => setBig(true)} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Maximize2 size={13} aria-hidden />Enlarge</button>
        <a href={url} download={file.name} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Download size={13} aria-hidden />Save</a>
        {onUse && <button type="button" onClick={() => onUse(file)} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised">Use in a message</button>}
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Copy size={13} aria-hidden />{copied === 'done' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy'}</button>
      </figcaption>
      {file.job ? (
        <div className="border-t border-ink-700 px-3 py-2">
          <PictureProgress jobId={file.job} quietWhenGone followsAgain={false} onAgainStarted={(job) => onAgain?.(job.id)} onChangeIt={onPictureChange} onUse={onPictureUse} />
        </div>
      ) : null}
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
