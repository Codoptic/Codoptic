'use client';

import { Plus } from 'lucide-react';
import { useRef } from 'react';
import { PICTURE_ACCEPT } from '@/components/code-space/pictures/pictureDraft';
import { FILE_ACCEPT } from '@/components/phone/FileDraft';
import { IconButton } from '@/components/ui';
import { TIC_FILES_MAX } from './attachFormat';

/** One button for photos and files alike: the phone's own picker then offers the camera, the library and files. */
export function AddButton({ busy, disabled, count, onAdd }: { busy: boolean; disabled: boolean; count: number; onAdd: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const full = count >= TIC_FILES_MAX;
  return (
    <>
      <IconButton icon={Plus} className="!h-11 !w-11" label="Add a photo or file" tip={full ? `${TIC_FILES_MAX} files is the most` : 'Add a photo or file'} busy={busy} disabled={disabled || full} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        accept={`${PICTURE_ACCEPT},${FILE_ACCEPT}`}
        multiple
        hidden
        aria-label="Choose photos or files to attach"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Cleared so choosing the same file again still counts as a change.
          event.target.value = '';
          if (files.length) onAdd(files);
        }}
      />
    </>
  );
}
