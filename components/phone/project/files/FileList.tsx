'use client';

import { ArrowUp, File as FileIcon, FileText, Folder, FolderPlus, ImageIcon, MoreVertical, Plus, Search } from 'lucide-react';
import { field, IconButton, Menu, Segmented, type MenuItem } from '@/components/ui';
import type { Entry } from './filesApi';

export const parentOf = (folder: string): string => (folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '');
export const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function ageText(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export type Found = { path: string; line?: number; text?: string };
export type ItemAction = 'rename' | 'move' | 'duplicate' | 'copy' | 'delete';

const ITEM_ITEMS: Array<{ id: ItemAction; label: string; tone?: MenuItem['tone']; separated?: boolean }> = [
  { id: 'rename', label: 'Rename' },
  { id: 'move', label: 'Move to…' },
  { id: 'duplicate', label: 'Duplicate' },
  { id: 'copy', label: 'Copy path' },
  { id: 'delete', label: 'Delete', tone: 'stop', separated: true },
];

const MODES = [
  { id: 'names' as const, label: 'Names' },
  { id: 'text' as const, label: 'Contents' },
];

export function FileList(props: {
  folder: string;
  state: { state: 'loading' | 'ready' | 'failed'; entries: Entry[]; leftOut: number; message?: string };
  search: { text: string; mode: 'names' | 'text' };
  found: { items: Found[]; more: boolean; busy: boolean; message?: string } | null;
  onFolder: (folder: string) => void;
  onOpen: (path: string) => void;
  onSearch: (search: { text: string; mode: 'names' | 'text' }) => void;
  onItem: (entry: Entry, action: ItemAction) => void;
  onNew: (kind: 'file' | 'folder') => void;
  onRetry: () => void;
}) {
  const { folder, state, search, found } = props;
  const crumbs = folder ? folder.split('/') : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-ink-700 px-1 py-1">
        <IconButton icon={ArrowUp} label="Up one folder" tip="Up one folder" className="!h-11 !w-11" disabled={!folder} onClick={() => props.onFolder(parentOf(folder))} />
        <nav aria-label="Folder path" className="min-w-0 flex-1 overflow-x-auto">
          <ol className="flex items-center gap-1 whitespace-nowrap text-base text-ink-300">
            <li>
              <button type="button" onClick={() => props.onFolder('')} className="inline-flex min-h-11 items-center rounded px-2 font-medium text-ink-100 active:bg-ink-800" aria-current={folder ? undefined : 'page'}>Project</button>
            </li>
            {crumbs.map((part, index) => {
              const path = crumbs.slice(0, index + 1).join('/');
              return (
                <li key={path} className="flex items-center">
                  <span aria-hidden className="text-ink-500">/</span>
                  <button type="button" onClick={() => props.onFolder(path)} className="inline-flex min-h-11 max-w-[12rem] items-center truncate rounded px-2 active:bg-ink-800" aria-current={index === crumbs.length - 1 ? 'page' : undefined} title={part}>{part}</button>
                </li>
              );
            })}
          </ol>
        </nav>
        <Menu
          label="New"
          align="end"
          items={[
            { id: 'file', label: 'New file', icon: FileText, onSelect: () => props.onNew('file') },
            { id: 'folder', label: 'New folder', icon: FolderPlus, onSelect: () => props.onNew('folder') },
          ]}
          trigger={(triggerProps) => (
            <button type="button" {...triggerProps} aria-label="New file or folder" title="New file or folder" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-accent active:bg-ink-800">
              <Plus size={22} aria-hidden />
            </button>
          )}
        />
      </div>
      <div className="flex flex-col gap-2 px-3 py-2">
        <label className="relative flex items-center">
          <span className="sr-only">Search files</span>
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3 text-ink-400" />
          <input
            type="search"
            value={search.text}
            onChange={(event) => props.onSearch({ ...search, text: event.target.value })}
            placeholder={search.mode === 'names' ? 'Find a file by name' : 'Find words inside files'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            className={`${field} !min-h-11 pl-9 font-mono`}
          />
        </label>
        <Segmented as="radio" label="Search by" value={search.mode} options={MODES} onChange={(mode) => props.onSearch({ ...search, mode })} className="[&_button]:min-h-11" />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {found ? (
          <SearchResults found={found} onOpen={props.onOpen} />
        ) : state.state === 'failed' ? (
          <div className="p-5">
            <p role="alert" className="text-base text-danger">{state.message}</p>
            <button type="button" onClick={props.onRetry} className="mt-2 inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Try again</button>
          </div>
        ) : state.state === 'loading' && !state.entries.length ? (
          <p role="status" className="p-5 text-base text-ink-300">Loading the files…</p>
        ) : (
          <>
            {!state.entries.length && <p className="p-5 text-base text-ink-300">{folder ? 'This folder is empty.' : 'The project has no files yet.'}</p>}
            <ul className="divide-y divide-ink-700">
              {state.entries.map((entry) => (
                <li key={entry.path} className="flex items-center">
                  <button type="button" onClick={() => (entry.type === 'dir' ? props.onFolder(entry.path) : props.onOpen(entry.path))} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 py-2 pl-3 text-left active:bg-ink-800" aria-label={entry.type === 'dir' ? `Open folder ${entry.name}` : `Open ${entry.name}`}>
                    <EntryIcon entry={entry} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base text-ink-100" title={entry.name}>{entry.name}</span>
                      <span className="block text-[13px] text-ink-400">{entry.type === 'dir' ? 'Folder' : sizeText(entry.size)} · {ageText(entry.modifiedAt)}</span>
                    </span>
                  </button>
                  <Menu
                    label={`For ${entry.name}`}
                    align="end"
                    items={ITEM_ITEMS.map((item) => ({ ...item, onSelect: () => props.onItem(entry, item.id) }))}
                    trigger={(triggerProps) => (
                      <button type="button" {...triggerProps} aria-label={`More for ${entry.name}`} title="More" className="mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-400 active:bg-ink-800">
                        <MoreVertical size={18} aria-hidden />
                      </button>
                    )}
                  />
                </li>
              ))}
            </ul>
            {state.leftOut > 0 && <p className="px-5 py-3 text-[13px] leading-5 text-ink-400">{state.leftOut} secret {state.leftOut === 1 ? 'file is' : 'files are'} left out. The phone does not show them.</p>}
          </>
        )}
      </div>
    </div>
  );
}

function EntryIcon({ entry }: { entry: Entry }) {
  if (entry.type === 'dir') return <Folder size={22} aria-hidden className="shrink-0 text-accent" />;
  if (/\.(png|jpe?g|gif|webp)$/i.test(entry.name)) return <ImageIcon size={22} aria-hidden className="shrink-0 text-ink-400" />;
  if (/\.(md|txt|json|ts|tsx|js|jsx|css|html|py|csv)$/i.test(entry.name)) return <FileText size={22} aria-hidden className="shrink-0 text-ink-400" />;
  return <FileIcon size={22} aria-hidden className="shrink-0 text-ink-400" />;
}

function SearchResults({ found, onOpen }: { found: { items: Found[]; more: boolean; busy: boolean; message?: string }; onOpen: (path: string) => void }) {
  if (found.message) return <p role="alert" className="p-5 text-base text-danger">{found.message}</p>;
  if (found.busy && !found.items.length) return <p role="status" className="p-5 text-base text-ink-300">Searching…</p>;
  if (!found.items.length) return <p className="p-5 text-base text-ink-300">Nothing matches.</p>;
  return (
    <>
      <ul className="divide-y divide-ink-700">
        {found.items.map((item, index) => (
          <li key={`${item.path}:${item.line ?? ''}:${index}`}>
            <button type="button" onClick={() => onOpen(item.path)} className="flex min-h-11 w-full flex-col justify-center gap-0.5 px-3 py-2 text-left active:bg-ink-800">
              <span className="truncate font-mono text-[13px] text-ink-300" title={item.path}>{item.path}{item.line ? `:${item.line}` : ''}</span>
              {item.text !== undefined && <span className="truncate font-mono text-base text-ink-100" title={item.text}>{item.text}</span>}
            </button>
          </li>
        ))}
      </ul>
      {found.more && <p className="px-5 py-3 text-[13px] text-ink-400">Showing the first {found.items.length}. Type more words to narrow it.</p>}
    </>
  );
}
