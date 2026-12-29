'use client';

import { FileText, Paperclip, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { IconButton } from '@/components/ui';
import { FILE_BYTES_MAX, FILE_COUNT_MAX, TEXT_FILE_EXTENSIONS } from '@/lib/remote/attachmentLimits';

/** The kinds the picker offers. The Mac checks the bytes too, so a renamed file is refused there. */
export const FILE_ACCEPT = [...TEXT_FILE_EXTENSIONS, 'pdf'].map((ext) => `.${ext}`).join(',');

export interface DraftFile { id: string; name: string; size: number; data: string }

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** The files chosen for one message: at most five, each under 10 MB, sent as base64 once the message is sent. */
export function useFileDraft(totalMax = Infinity) {
  const [items, setItems] = useState<DraftFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async (picked: File[]) => {
    const room = FILE_COUNT_MAX - items.length;
    const notes: string[] = [];
    if (picked.length > room) notes.push(`Attach at most ${FILE_COUNT_MAX} files to one message.`);
    setBusy(true);
    setError(null);
    const added: DraftFile[] = [];
    let total = items.reduce((sum, item) => sum + item.size, 0);
    for (const file of picked.slice(0, Math.max(0, room))) {
      if (file.size > FILE_BYTES_MAX) {
        notes.push(`${file.name} is over 10 MB, so it is not attached.`);
        continue;
      }
      if (total + file.size > totalMax) {
        notes.push(`${file.name} would take the files past ${Math.round(totalMax / 1024 / 1024)} MB, so it is not attached.`);
        continue;
      }
      total += file.size;
      added.push({ id: `${Date.now()}-${added.length}-${file.name}`, name: file.name, size: file.size, data: await readBase64(file).catch(() => '') });
    }
    setBusy(false);
    setItems((now) => [...now, ...added.filter((item) => item.data)]);
    if (notes.length) setError(notes.join(' '));
  };
  return {
    items,
    error,
    busy,
    add,
    remove: (id: string) => setItems((now) => now.filter((item) => item.id !== id)),
    clear: () => setItems([]),
    toRequest: () => items.map(({ name, data }) => ({ name, data })),
  };
}

export function FileButton({ busy, disabled, count, onAdd, touch }: { busy: boolean; disabled: boolean; count: number; touch?: boolean; onAdd: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton icon={Paperclip} className={touch ? '!h-11 !w-11' : undefined} label="Attach a file" tip={count >= FILE_COUNT_MAX ? `${FILE_COUNT_MAX} files is the most` : 'Attach a text or PDF file'} busy={busy} disabled={disabled || count >= FILE_COUNT_MAX} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        accept={FILE_ACCEPT}
        multiple
        hidden
        aria-label="Choose files to attach"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Cleared so choosing the same file again still fires a change.
          event.target.value = '';
          if (files.length) onAdd(files);
        }}
      />
    </>
  );
}

export function FileTray({ items, error, busy, onRemove }: { items: DraftFile[]; error: string | null; busy: boolean; onRemove: (id: string) => void }) {
  if (!items.length && !error && !busy) return null;
  return (
    <div className="space-y-1.5">
      {busy && <p role="status" className="text-sm text-ink-400">Reading the files…</p>}
      {items.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Files to send">
          {items.map((item) => (
            <li key={item.id} className="flex max-w-full items-center gap-1 rounded-xl border border-ink-600 bg-ink-900 py-0.5 pl-2.5">
              <FileText size={16} aria-hidden className="shrink-0 text-ink-400" />
              <span className="min-w-0 truncate text-sm text-ink-200">{item.name}</span>
              <span className="shrink-0 text-sm text-ink-400">{Math.max(1, Math.round(item.size / 1024))} KB</span>
              <IconButton icon={X} label={`Remove ${item.name}`} tip="Remove" className="!h-8 !w-8 [@media(pointer:coarse)]:!h-11 [@media(pointer:coarse)]:!w-11" onClick={() => onRemove(item.id)} />
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-sm leading-5 text-danger">{error}</p>}
    </div>
  );
}
