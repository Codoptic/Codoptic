// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ThreadItems } from '../Thread';
import { nextCheckWords } from '../TicScreen';
import { attachedHeader, fileHead } from '../attachFormat';
import type { ChoiceEntry } from '../liveTypes';
import type { Routine } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 11, 28, 9, 30).getTime();
const sentWithFile = [
  'Read the lease',
  '',
  attachedHeader('0123456789abcdef', 1),
  '',
  fileHead(1, 'text', 'lease.txt', 1),
  'Rent is 500 a week and the secret clause is hidden here.',
  '--- End of file 1 ---',
].join('\n');

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(entries: ChoiceEntry[], onEdit?: (text: string) => void) {
  act(() => {
    root.render(<ol><ThreadItems entries={entries} now={NOW} name="Tic" onEdit={onEdit} /></ol>);
  });
}

describe('a message with files in the thread', () => {
  it('shows the typed words and the file name, and keeps the file text out of the bubble', () => {
    render([{ id: 'n1', at: NOW, role: 'note', text: sentWithFile, untrusted: true, private: true, via: 'mac' }]);
    expect(host.textContent).toContain('Read the lease');
    const chips = host.querySelector('[aria-label="Files you sent"]');
    expect(chips?.textContent).toContain('lease.txt');
    expect(chips?.textContent).toContain('1 KB');
    expect(host.textContent).not.toContain('secret clause');
    expect(host.textContent).not.toContain('--- File 1');
  });

  it('marks a file that could not be read', () => {
    const text = ['Look', '', attachedHeader('fedcba9876543210', 1), '', fileHead(1, 'picture', 'cat.png', 240), 'Not read: the model on this Mac that reads pictures is not running.', '--- End of picture 1 ---'].join('\n');
    render([{ id: 'n2', at: NOW, role: 'note', text, untrusted: true, private: true }]);
    expect(host.textContent).toContain('Not read');
    expect(host.textContent).toContain('cat.png');
  });

  it('offers Edit for the typed words only when there are no files', () => {
    const edits: string[] = [];
    render([{ id: 'n1', at: NOW, role: 'note', text: sentWithFile, untrusted: true, private: true }], (text) => edits.push(text));
    expect(host.querySelector('[aria-label="Edit this message"]')).toBeNull();
    render([{ id: 'y1', at: NOW, role: 'you', text: 'Plain words' }], (text) => edits.push(text));
    const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit this message"]');
    expect(edit).not.toBeNull();
    act(() => edit!.click());
    expect(edits).toEqual(['Plain words']);
  });

  it('still hides any note that has no files, as before', () => {
    render([{ id: 'n3', at: NOW, role: 'note', text: 'The person declined: send the mail' }]);
    expect(host.textContent).toContain('The person declined: send the mail');
    expect(host.querySelector('[aria-label="Files you sent"]')).toBeNull();
  });
});

describe('the next check on the empty screen', () => {
  const check = (over: Partial<Routine>): Routine => ({
    id: 'r1', kind: 'checkin', title: 'Check in', instruction: 'Look', timing: { every: 'hour' } as unknown as Routine['timing'], enabled: true, createdAt: 1, nextAt: NOW + 5.5 * 60 * 60_000, failures: 0, ...over,
  });

  it('shows the time of the next check-in, today', () => {
    expect(nextCheckWords([check({})], NOW)).toBe(`Next check ${new Date(NOW + 5.5 * 60 * 60_000).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')}`);
  });

  it('picks the nearest enabled check-in and skips past or off ones', () => {
    const soon = check({ id: 'soon', nextAt: NOW + 60_000 });
    const off = check({ id: 'off', enabled: false, nextAt: NOW + 30_000 });
    const past = check({ id: 'past', nextAt: NOW - 1 });
    const later = check({ id: 'later', nextAt: NOW + 3 * 60 * 60_000 });
    expect(nextCheckWords([later, off, past, soon], NOW)).toBe(`Next check ${new Date(NOW + 60_000).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')}`);
  });

  it('shows nothing when no check-in is due', () => {
    expect(nextCheckWords([check({ kind: 'routine' })], NOW)).toBeNull();
    expect(nextCheckWords([], NOW)).toBeNull();
  });
});
