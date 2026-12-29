'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToolImage } from '@/lib/agent/providers/types';
import { PICTURE_MAX_BYTES, PICTURE_MAX_COUNT, sniffPictureType, type PictureMediaType } from '@/lib/code-space/images/pictures';

/** The file types the picker and paste accept. SVG is left out on purpose: the server refuses it too. */
export const PICTURE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const PICTURE_TYPES = new Set(PICTURE_ACCEPT.split(','));
/** A picture bigger than this is refused before the browser tries to decode it. */
const SOURCE_MAX_BYTES = 25 * 1024 * 1024;
/** The longest side a picture is shrunk to. A model reads a picture this size well and it keeps the upload small. */
const MAX_EDGE = 1568;
const JPEG_QUALITIES = [0.85, 0.7, 0.55];
const SHRINK_ROUNDS = 4;

export interface DraftPicture {
  id: string;
  name: string;
  mediaType: PictureMediaType;
  /** Base64 of the bytes, no data-URL prefix. */
  data: string;
  /** An object URL for the thumbnail; revoked when the picture leaves the draft. */
  previewUrl: string;
}

export function isPictureFile(file: Pick<File, 'type'>): boolean {
  return PICTURE_TYPES.has(file.type);
}

/** The size that keeps the longest side at or under maxEdge, keeping the shape. Never enlarges. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Base64 of bytes, built in chunks so a large picture does not overflow the argument list of String.fromCharCode. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

function readHead(file: Blob, length = 16): Promise<Uint8Array> {
  return file.slice(0, length).arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

/** Shrinks a picture to a JPEG under the size limit, trying lower quality and then smaller sizes. Null when none fits. */
async function shrinkToJpeg(file: File): Promise<Uint8Array | null> {
  const bitmap = await createImageBitmap(file);
  try {
    let size = fitWithin(bitmap.width, bitmap.height, MAX_EDGE);
    for (let round = 0; round < SHRINK_ROUNDS; round += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext('2d');
      if (!context) return null;
      // A transparent picture becomes JPEG: put it on white so it does not turn black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      for (const quality of JPEG_QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) return null;
        if (blob.size <= PICTURE_MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
      }
      size = { width: Math.max(1, Math.round(size.width * 0.7)), height: Math.max(1, Math.round(size.height * 0.7)) };
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/**
 * Turn one picked file into a picture the server will accept: type checked by its bytes, size capped, and shrunk when
 * it is too big or too wide. A picture that already fits goes unchanged (a GIF keeps its frames that way).
 */
export async function preparePicture(file: File): Promise<Omit<DraftPicture, 'id' | 'previewUrl'> & { bytes: Uint8Array }> {
  const name = file.name || 'picture';
  if (file.size > SOURCE_MAX_BYTES) throw new Error(`${name} is larger than 25 MB. Choose a smaller picture.`);
  const head = await readHead(file);
  if (!sniffPictureType(head)) throw new Error(`${name} is not a PNG, JPEG, WebP or GIF picture.`);
  let bytes: Uint8Array | null = null;
  if (file.size <= PICTURE_MAX_BYTES) {
    const bitmap = await createImageBitmap(file);
    const fits = Math.max(bitmap.width, bitmap.height) <= MAX_EDGE;
    bitmap.close();
    if (fits) bytes = new Uint8Array(await file.arrayBuffer());
  }
  if (!bytes) bytes = await shrinkToJpeg(file);
  if (!bytes) throw new Error(`${name} is too large even after shrinking. Choose a smaller picture.`);
  const mediaType = sniffPictureType(bytes);
  if (!mediaType) throw new Error(`${name} could not be prepared. Choose another picture.`);
  return { name, mediaType, data: bytesToBase64(bytes), bytes };
}

export interface PictureDraft {
  items: DraftPicture[];
  error: string | null;
  busy: boolean;
  add: (files: File[]) => Promise<void>;
  remove: (id: string) => void;
  clear: () => void;
  /** Puts back the pictures of another conversation, without revoking their previews. */
  replace: (next: DraftPicture[]) => void;
  /** The pictures as the run request sends them. */
  toRequest: () => ToolImage[];
}

/** The pictures attached to the prompt being written. Holds object URLs, so it frees them when it leaves the page. */
export function usePictureDraft(): PictureDraft {
  const [items, setItems] = useState<DraftPicture[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const itemsRef = useRef<DraftPicture[]>([]);

  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) URL.revokeObjectURL(item.previewUrl);
    };
  }, []);

  const add = useCallback(async (files: File[]) => {
    const rejected = files.filter((file) => !isPictureFile(file));
    const allowed = files.filter(isPictureFile);
    const room = PICTURE_MAX_COUNT - itemsRef.current.length;
    if (rejected.length) setError('Only PNG, JPEG, WebP and GIF pictures can be attached.');
    if (!allowed.length) return;
    if (room <= 0) {
      setError(`You can attach up to ${PICTURE_MAX_COUNT} pictures. Remove one to add another.`);
      return;
    }
    if (allowed.length > room) setError(`Only ${room} more picture${room === 1 ? ' fits' : 's fit'}: up to ${PICTURE_MAX_COUNT} per prompt.`);
    else if (!rejected.length) setError(null);
    setBusy(true);
    try {
      for (const file of allowed.slice(0, room)) {
        try {
          const prepared = await preparePicture(file);
          const previewUrl = URL.createObjectURL(new Blob([new Uint8Array(prepared.bytes)], { type: prepared.mediaType }));
          const picture: DraftPicture = {
            id: `picture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            name: prepared.name,
            mediaType: prepared.mediaType,
            data: prepared.data,
            previewUrl,
          };
          itemsRef.current = [...itemsRef.current, picture];
          setItems(itemsRef.current);
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : 'That picture could not be attached.');
        }
      }
    } finally {
      setBusy(false);
    }
  }, []);

  const remove = useCallback((id: string) => {
    const gone = itemsRef.current.find((item) => item.id === id);
    if (gone) URL.revokeObjectURL(gone.previewUrl);
    itemsRef.current = itemsRef.current.filter((item) => item.id !== id);
    setItems(itemsRef.current);
    setError(null);
  }, []);

  const clear = useCallback(() => {
    for (const item of itemsRef.current) URL.revokeObjectURL(item.previewUrl);
    itemsRef.current = [];
    setItems([]);
    setError(null);
  }, []);

  const toRequest = useCallback((): ToolImage[] => itemsRef.current.map((item) => ({ mediaType: item.mediaType, data: item.data })), []);

  const replace = useCallback((next: DraftPicture[]) => {
    itemsRef.current = next;
    setItems(next);
    setError(null);
  }, []);

  return { items, error, busy, add, remove, clear, replace, toRequest };
}
