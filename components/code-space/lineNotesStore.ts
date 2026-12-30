'use client';

import { useSyncExternalStore } from 'react';
import { keep, keptAt } from '@/components/phone/kept';
import { lineNoteMessage, NOTE_MAX, type LineNote } from './lineNotes';

/**
 * Line notes waiting for the next message. Shared by the change view and the composer, and kept in this browser for a day,
 * so a reload does not lose them. The diffs are the latest ones the change view showed, so a note can tell whether its line moved.
 */
const KEPT = 'code-line-notes';
let notes: LineNote[] = keptAt<LineNote[]>(KEPT) ?? [];
let diffs: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

function set(next: LineNote[]) {
  notes = next;
  keep(KEPT, next.length ? next : null);
  listeners.forEach((listener) => listener());
}

export function getLineNotes(): LineNote[] {
  return notes;
}

export function addLineNote(input: Omit<LineNote, 'id'>): string | null {
  const text = input.text.trim().slice(0, NOTE_MAX);
  if (!text) return null;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  set([...notes, { ...input, id, text }]);
  return id;
}

export function editLineNote(id: string, text: string): boolean {
  const clean = text.trim().slice(0, NOTE_MAX);
  if (!clean) return false;
  set(notes.map((note) => (note.id === id ? { ...note, text: clean } : note)));
  return true;
}

export function removeLineNote(id: string): void {
  set(notes.filter((note) => note.id !== id));
}

export function clearLineNotes(): void {
  set([]);
}

/** The latest diff of each changed file. Notes compare against it. */
export function publishDiffs(next: ReadonlyMap<string, string>): void {
  const same = next.size === diffs.size && [...next].every(([path, diff]) => diffs.get(path) === diff);
  if (same) return;
  diffs = new Map(next);
  listeners.forEach((listener) => listener());
}

export function latestDiffs(): ReadonlyMap<string, string> {
  return diffs;
}

/** The message text for the waiting notes, and the notes are taken: they go with this message only. Empty when there are none. */
export function takeLineNoteMessage(): string {
  if (!notes.length) return '';
  const message = lineNoteMessage(notes, diffs);
  set([]);
  return message;
}

/** The words to send, with the waiting notes in front of them. Takes the notes, so they go with this message only. */
export function withLineNotes(value: string): string {
  const note = takeLineNoteMessage();
  if (!note) return value;
  return value.trim() ? `${note}\n\n${value}` : note;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useLineNotes(): LineNote[] {
  return useSyncExternalStore(subscribe, getLineNotes, getLineNotes);
}

export function useLatestDiffs(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, latestDiffs, latestDiffs);
}
