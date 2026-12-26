'use client';

import { ImagePlus, X } from 'lucide-react';
import { useRef } from 'react';
import { IconButton } from '@/components/ui';
import { PICTURE_MAX_COUNT } from '@/lib/code-space/images/pictures';
import { PICTURE_ACCEPT, type DraftPicture } from './pictureDraft';

/** Chooses pictures to go with the next prompt. Pasting and dropping them onto the prompt works too. */
/** `touch`: sized for a thumb, on the phone. */
export function PictureButton({ busy, disabled, count, onAdd, touch }: { busy: boolean; disabled: boolean; count: number; touch?: boolean; onAdd: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <IconButton icon={ImagePlus} className={touch ? '!h-11 !w-11' : undefined} label="Add picture" tip={count >= PICTURE_MAX_COUNT ? `${PICTURE_MAX_COUNT} pictures is the most` : 'Add a picture'} busy={busy} disabled={disabled || count >= PICTURE_MAX_COUNT} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        accept={PICTURE_ACCEPT}
        multiple
        hidden
        aria-label="Choose pictures to attach"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Clear the input so choosing the same picture again still fires a change.
          event.target.value = '';
          if (files.length) onAdd(files);
        }}
      />
    </>
  );
}

/** The pictures waiting to go with the next prompt, each removable, and where they are sent. */
export function PictureTray({ items, error, busy, onRemove }: { items: DraftPicture[]; error: string | null; busy: boolean; onRemove: (id: string) => void }) {
  if (!items.length && !error && !busy) return null;
  return (
    <div data-picture-tray className="mb-2 flex min-w-0 flex-col gap-2">
      {items.length ? (
        <ul aria-label="Pictures for this prompt" className="flex flex-wrap gap-2">
          {items.map((item, index) => (
            <li key={item.id} className="relative h-16 w-16 overflow-hidden [@media(pointer:coarse)]:h-20 [@media(pointer:coarse)]:w-20 rounded-lg border border-ink-700 bg-ink-850">
              <img src={item.previewUrl} width={64} height={64} alt={`Picture ${index + 1}: ${item.name}`} className="h-full w-full object-cover" />
              <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove picture: ${item.name}`} className="absolute right-0 top-0 flex h-7 w-7 items-center justify-center rounded-bl-lg [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 bg-ink-900/90 text-ink-100 hover:text-danger">
                <X size={14} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-[13px] leading-[18px] text-ink-400" aria-live="polite">
        {busy ? 'Preparing pictures…' : items.length ? 'Pictures are sent to the model provider with this prompt. Only a model that can see pictures receives them.' : ''}
      </p>
      {error ? <p role="alert" className="text-[13px] leading-[18px] text-danger">{error}</p> : null}
    </div>
  );
}
