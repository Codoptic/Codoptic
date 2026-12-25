'use client';

import { useRef } from 'react';
import { PICTURE_MAX_COUNT } from '@/lib/code-space/images/pictures';
import { PICTURE_ACCEPT, type DraftPicture } from './pictureDraft';

export interface PictureTrayProps {
  items: DraftPicture[];
  error: string | null;
  busy: boolean;
  /** Turn off adding (a run is going); pictures already attached stay listed. */
  disabled?: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
}

/** The pictures waiting to go with the next prompt: an Add button, thumbnails that can each be removed, and what happens to them. */
export function PictureTray({ items, error, busy, disabled = false, onAdd, onRemove }: PictureTrayProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const full = items.length >= PICTURE_MAX_COUNT;
  return (
    <div data-picture-tray className="mb-2 flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || busy || full}
          className="rounded-md border border-ink-700 px-2 py-1 text-[12px] text-ink-300 hover:text-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cool disabled:opacity-40"
        >
          Add picture
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={PICTURE_ACCEPT}
          multiple
          className="hidden"
          aria-label="Choose pictures to attach"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // Clear the input so choosing the same picture again still fires a change.
            event.target.value = '';
            if (files.length) onAdd(files);
          }}
        />
        <span className="text-[12px] text-ink-400" aria-live="polite">
          {busy ? 'Preparing pictures…' : items.length ? `${items.length} of ${PICTURE_MAX_COUNT} pictures` : ''}
        </span>
      </div>
      {items.length ? (
        <ul aria-label="Pictures for this prompt" className="flex flex-wrap gap-2">
          {items.map((item, index) => (
            <li key={item.id} className="relative h-16 w-16 overflow-hidden rounded border border-ink-700 bg-ink-900">
              <img src={item.previewUrl} alt={`Picture ${index + 1}: ${item.name}`} className="h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                aria-label={`Remove picture: ${item.name}`}
                className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink-900/90 text-[12px] leading-none text-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-cool"
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {items.length ? (
        <p className="text-[12px] leading-4 text-ink-400">
          Pictures are sent to the model provider with this prompt. Only a model that can see pictures receives them.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[12px] leading-4 text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
