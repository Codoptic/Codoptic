'use client';

import { FileText, ImageOff } from 'lucide-react';
import { useState } from 'react';
import { Dialog } from '@/components/ui';
import type { AttachedFile } from '@/lib/remote/attachmentLimits';

/** What a person sent with a message, beside it: pictures as pictures, which open large, and other files by name. `route` serves them. */
export function AttachedFiles({ files, route }: { files: readonly AttachedFile[]; route: string }) {
  const [open, setOpen] = useState<AttachedFile | null>(null);
  const src = (file: AttachedFile) => `${route}?id=${encodeURIComponent(file.id)}`;
  const pictures = files.filter((file) => file.kind === 'picture');
  const others = files.filter((file) => file.kind !== 'picture');
  return (
    <div className="ml-auto flex max-w-[85%] flex-col items-end gap-1.5">
      {pictures.length > 0 && (
        <ul aria-label="Pictures you sent" className="flex flex-wrap justify-end gap-1.5">
          {pictures.map((file, index) => (
            <li key={file.id}><Picture src={src(file)} label={`Picture ${index + 1}`} alone={pictures.length === 1} onOpen={() => setOpen(file)} /></li>
          ))}
        </ul>
      )}
      {others.map((file) => (
        <a key={file.id} href={src(file)} download={file.name} className="flex min-h-11 max-w-full items-center gap-2 rounded-xl border border-ink-600 bg-ink-900 px-3 text-sm text-ink-200">
          <FileText size={16} aria-hidden className="shrink-0 text-accent" />
          <span className="min-w-0 truncate">{file.name}</span>
          <span className="shrink-0 text-ink-400">{file.kb} KB</span>
        </a>
      ))}
      {open && (
        <Dialog title={`Picture ${pictures.indexOf(open) + 1}`} onClose={() => setOpen(null)} width={1000}>
          <img src={src(open)} alt={`Picture ${pictures.indexOf(open) + 1} you sent`} className="mx-auto max-h-[75dvh] max-w-full rounded-lg object-contain" />
        </Dialog>
      )}
    </div>
  );
}

function Picture({ src, label, alone, onOpen }: { src: string; label: string; alone: boolean; onOpen: () => void }) {
  const [gone, setGone] = useState(false);
  const size = alone ? 'h-44 w-60 max-w-full' : 'h-24 w-24';
  if (gone) return <span className={`${size} flex flex-col items-center justify-center gap-1 rounded-xl border border-ink-600 bg-ink-900 text-[13px] text-ink-400`}><ImageOff size={18} aria-hidden />Not kept</span>;
  return (
    <button type="button" onClick={onOpen} aria-label={`Open ${label.toLowerCase()}`} className={`${size} block overflow-hidden rounded-xl border border-ink-600 bg-ink-900`}>
      <img src={src} alt={label} loading="lazy" onError={() => setGone(true)} className="h-full w-full object-cover" />
    </button>
  );
}
