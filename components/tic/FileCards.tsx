'use client';
import { Copy, Download, ExternalLink, FileText, Maximize2 } from 'lucide-react';
import { useState } from 'react';
import type { TicFile } from '@/lib/tic/types';

/** The address the app loads a Tic file from. The server serves only files inside Tic's folder. */
export function ticFileUrl(file: Pick<TicFile, 'path'>): string {
  return `/api/tic/files?path=${encodeURIComponent(file.path)}`;
}

const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export const isPicture = (file: Pick<TicFile, 'mime'>): boolean => PICTURE_TYPES.has(file.mime);

/** One card per file a tool returned. Pictures show inline; everything else is a card with its name and type. */
export function FileCards({ files }: { files: TicFile[] }) {
  return (
    <div className="mt-2 flex w-full max-w-[86%] flex-col gap-2">
      {files.map((file) => (isPicture(file) ? <PictureCard key={file.path} file={file} /> : <DocumentCard key={file.path} file={file} />))}
    </div>
  );
}

function PictureCard({ file }: { file: TicFile }) {
  const [big, setBig] = useState(false);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const url = ticFileUrl(file);
  const copy = async () => {
    try {
      const blob = await (await fetch(url)).blob();
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <figure className="overflow-hidden rounded-lg border border-ink-700 bg-ink-900">
      <button type="button" onClick={() => setBig(true)} aria-label={`Enlarge ${file.name}`} className="block w-full">
        {/* eslint-disable-next-line @next/next/no-img-element -- served by Tic's own route, not an optimised asset */}
        <img src={url} alt={file.name} className="max-h-72 w-full object-contain" />
      </button>
      <figcaption className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12px] text-ink-400">
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <button type="button" onClick={() => setBig(true)} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Maximize2 size={13} aria-hidden />Enlarge</button>
        <a href={url} download={file.name} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Download size={13} aria-hidden />Save</a>
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-raised"><Copy size={13} aria-hidden />{copied === 'done' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy'}</button>
      </figcaption>
      {big && (
        <div role="dialog" aria-modal="true" aria-label={file.name} onClick={() => setBig(false)} onKeyDown={(e) => e.key === 'Escape' && setBig(false)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={file.name} className="max-h-full max-w-full object-contain" />
        </div>
      )}
    </figure>
  );
}

function DocumentCard({ file }: { file: TicFile }) {
  const url = ticFileUrl(file);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
      <FileText size={22} aria-hidden className="shrink-0 text-ink-400" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-ink-100">{file.name}</p>
        <p className="text-[12px] text-ink-400">{file.mime}</p>
      </div>
      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] hover:bg-raised"><ExternalLink size={13} aria-hidden />Open</a>
      <a href={url} download={file.name} className="inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] hover:bg-raised"><Download size={13} aria-hidden />Save</a>
    </div>
  );
}
