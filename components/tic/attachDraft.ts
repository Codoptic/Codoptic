'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { bytesToBase64, isPictureFile, preparePicture } from '@/components/code-space/pictures/pictureDraft';
import { TEXT_FILE_EXTENSIONS } from '@/lib/remote/attachmentLimits';
import { kilobytes, TIC_FILE_BYTES_MAX, TIC_FILES_MAX, TIC_MESSAGE_BYTES_MAX, type AttachmentRef, type TicFileKind } from './attachFormat';

const TEXT_OR_PDF = new RegExp(`\\.(${[...TEXT_FILE_EXTENSIONS, 'pdf'].join('|')})$`, 'i');

/** A file the phone has staged on the Mac: its id, and what the Mac said it is. */
export interface Staged { id: string; name: string; kind: TicFileKind; kb: number }

/** Phone: sends one file to the Mac to keep until the message goes. Null on the Mac, which sends files with the message. */
export type Stage = (name: string, data: string) => Promise<Staged>;

export interface DraftAttachment {
  id: string;
  name: string;
  kind: TicFileKind;
  kb: number;
  /** Raw bytes, before base64: counted against the message's total. */
  bytes: number;
  /** A thumbnail for a picture, revoked when the picture leaves the draft. */
  previewUrl: string | null;
  ref: AttachmentRef;
}

export interface AttachDraft {
  items: DraftAttachment[];
  error: string | null;
  /** A file is being read or staged: the message waits for it. */
  busy: boolean;
  add: (files: File[]) => Promise<void>;
  remove: (id: string) => void;
  clear: () => void;
  /** What the message carries: the staged ids, or the files themselves on the Mac. */
  refs: () => AttachmentRef[];
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(bytesToBase64(new Uint8Array(reader.result as ArrayBuffer)));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

/** One picked file, ready for the message: a picture shrunk on this device, or a text or PDF file as it is. */
async function prepare(file: File, stage: Stage | null): Promise<DraftAttachment> {
  let previewUrl: string | null = null;
  try {
    let name: string;
    let data: string;
    let bytes: number;
    let kind: TicFileKind;
    if (isPictureFile(file)) {
      const picture = await preparePicture(file);
      name = picture.name;
      data = picture.data;
      bytes = picture.bytes.length;
      kind = 'picture';
      previewUrl = URL.createObjectURL(new Blob([new Uint8Array(picture.bytes)], { type: picture.mediaType }));
    } else {
      if (!TEXT_OR_PDF.test(file.name)) throw new Error(`${file.name} is not a picture, text, Markdown, CSV, JSON, log or PDF file. Other files are refused.`);
      if (file.size > TIC_FILE_BYTES_MAX) throw new Error(`${file.name} is over 4 MB, so it is not attached.`);
      name = file.name;
      data = await readBase64(file);
      bytes = file.size;
      kind = /\.pdf$/i.test(file.name) ? 'pdf' : 'text';
    }
    if (stage) {
      const staged = await stage(name, data);
      return { id: staged.id, name: staged.name, kind: staged.kind, kb: staged.kb, bytes, previewUrl, ref: { id: staged.id } };
    }
    return { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, name, kind, kb: kilobytes(bytes), bytes, previewUrl, ref: { name, data } };
  } catch (failure) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    throw failure;
  }
}

/** The files and pictures chosen for the next message. Holds thumbnails, so it frees them when it leaves the page. */
export function useAttachDraft(stage: Stage | null): AttachDraft {
  const [items, setItems] = useState<DraftAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const itemsRef = useRef<DraftAttachment[]>([]);
  const stageRef = useRef(stage);
  useLayoutEffect(() => {
    stageRef.current = stage;
  });

  const commit = useCallback((next: DraftAttachment[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  useEffect(() => () => {
    for (const item of itemsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }, []);

  const add = useCallback(async (files: File[]) => {
    const room = TIC_FILES_MAX - itemsRef.current.length;
    if (room <= 0) {
      setError(`Attach at most ${TIC_FILES_MAX} files to one message.`);
      return;
    }
    const notes: string[] = files.length > room ? [`Attach at most ${TIC_FILES_MAX} files to one message.`] : [];
    setBusy(true);
    setError(null);
    try {
      for (const file of files.slice(0, room)) {
        try {
          const added = await prepare(file, stageRef.current);
          const total = itemsRef.current.reduce((sum, item) => sum + item.bytes, 0);
          if (total + added.bytes > TIC_MESSAGE_BYTES_MAX) {
            if (added.previewUrl) URL.revokeObjectURL(added.previewUrl);
            notes.push(`${file.name} would take the files past 5 MB, so it is not attached.`);
            continue;
          }
          commit([...itemsRef.current, added]);
        } catch (failure) {
          notes.push(failure instanceof Error ? failure.message : `${file.name} could not be attached.`);
        }
      }
    } finally {
      setBusy(false);
      setError(notes.length ? notes.join(' ') : null);
    }
  }, [commit]);

  const remove = useCallback((id: string) => {
    const gone = itemsRef.current.find((item) => item.id === id);
    if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
    commit(itemsRef.current.filter((item) => item.id !== id));
    setError(null);
  }, [commit]);

  const clear = useCallback(() => {
    for (const item of itemsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    commit([]);
    setError(null);
  }, [commit]);

  const refs = useCallback((): AttachmentRef[] => itemsRef.current.map((item) => item.ref), []);

  return { items, error, busy, add, remove, clear, refs };
}
