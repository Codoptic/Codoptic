'use client';

import { File, Server } from 'lucide-react';
import { useCallback, useEffect, useState, type RefObject } from 'react';
import { serverResourceToken, suggestServerResources, type ServerResourceRef } from '@/lib/code-space/mentions/serverResourceMentions';

export interface Command { name: string; description: string; argumentHint?: string; aliases?: string[] }

/** The word starting with this sign that is being typed at the caret, if there is one. */
export const signAt = (sign: '/' | '@', text: string, caret: number): { from: number; word: string } | null => {
  const found = (sign === '/' ? /(?:^|\s)\/([\w:.-]*)$/ : /(?:^|\s)@([^\s@]*)$/).exec(text.slice(0, caret));
  return found ? { from: caret - found[1]!.length - 1, word: found[1]!.toLowerCase() } : null;
};

/** Commands whose name starts with the word first, then those that hold it. */
export function matching<T extends { name: string; aliases?: string[] }>(commands: readonly T[], word: string): T[] {
  const names = (item: T) => [item.name, ...(item.aliases ?? [])];
  const starts = commands.filter((item) => names(item).some((name) => name.toLowerCase().startsWith(word)));
  return [...starts, ...commands.filter((item) => !starts.includes(item) && item.name.toLowerCase().includes(word))];
}

const SHOWN = 40;

/**
 * What / and @ offer in a message box: the project's commands and skills (and the app's own, when given), its files and its tool servers' resources. Several can
 * go in one message. `taken` names, the person's own commands, win over the app's.
 */
export function useSuggest({ projectId, text, setText, box, app = [] }: { projectId: string | undefined; text: string; setText: (next: string) => void; box: RefObject<HTMLTextAreaElement | null>; app?: readonly Command[] }) {
  const [caret, setCaret] = useState(0);
  const [commands, setCommands] = useState<Command[]>([]);
  const [resources, setResources] = useState<ServerResourceRef[]>([]);
  const [files, setFiles] = useState<{ word: string; paths: string[] } | null>(null);

  useEffect(() => {
    setCommands([]);
    setResources([]);
    if (!projectId) return;
    const stop = new AbortController();
    fetch(`/api/phone/commands?project=${encodeURIComponent(projectId)}`, { signal: stop.signal }).then((answer) => (answer.ok ? answer.json() : null)).then((value: { commands?: Command[]; resources?: ServerResourceRef[] } | null) => { if (value) { setCommands(value.commands ?? []); setResources(value.resources ?? []); } }, () => undefined);
    return () => stop.abort();
  }, [projectId]);

  const slash = signAt('/', text, caret);
  const at = slash ? null : signAt('@', text, caret);
  const word = at?.word;
  useEffect(() => {
    if (word === undefined || !projectId) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/phone/projects/${projectId}/find?q=${encodeURIComponent(word)}`, { signal: stop.signal }).then((answer) => (answer.ok ? answer.json() : null)).then((value: { files?: Array<{ path: string }> } | null) => { if (value) setFiles({ word, paths: (value.files ?? []).map((file) => file.path) }); }, () => undefined);
    }, 120);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [word, projectId]);

  const put = useCallback((next: string, to: number) => {
    setText(next);
    setCaret(to);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(to, to); });
  }, [setText, box]);
  const insert = (from: number, name: string) => put(`${text.slice(0, from)}${name} ${text.slice(caret).trimStart()}`, from + name.length + 1);
  /** The button for people who do not want to look for the sign on their keyboard. */
  const open = (sign: '/' | '@') => {
    const next = text && !/\s$/.test(text) ? `${text} ${sign}` : `${text}${sign}`;
    put(next, next.length);
  };
  const names = new Set(commands.map((item) => item.name));
  const all = [...app.filter((item) => !names.has(item.name)), ...commands];
  const offered = slash ? matching(all, slash.word).slice(0, SHOWN) : [];
  const served = at ? suggestServerResources(resources, at.word) : [];
  const ROW = 'flex min-h-11 w-full flex-col justify-center rounded-xl px-3 py-1.5 text-left active:bg-ink-800';
  // The box keeps the keyboard while something is chosen.
  const hold = (event: React.PointerEvent) => event.preventDefault();

  const list = slash ? (
    <ul aria-label="Commands and skills" className="-mx-1 max-h-[38dvh] overflow-y-auto overscroll-contain">
      {offered.map((command) => (
        <li key={command.name}><button type="button" onPointerDown={hold} onClick={() => insert(slash.from, `/${command.name}`)} className={ROW}>
          <span className="max-w-full truncate text-base leading-6 text-ink-100">/{command.name}{command.argumentHint && <span className="text-ink-400"> {command.argumentHint}</span>}</span>
          <span className="line-clamp-1 text-[13px] leading-5 text-ink-400">{command.description}</span>
        </button></li>
      ))}
      {!offered.length && <li className="px-3 py-2 text-sm text-ink-400">{all.length ? 'No command is called that.' : 'No commands here yet.'}</li>}
    </ul>
  ) : at ? (
    <ul aria-label={resources.length ? 'Files and resources' : 'Files'} className="-mx-1 max-h-[38dvh] overflow-y-auto overscroll-contain">
      {files?.paths.map((path) => (
        <li key={path}><button type="button" onPointerDown={hold} onClick={() => insert(at.from, `@${path}`)} className={`${ROW} !flex-row !items-center !justify-start gap-3`}>
          <File size={18} aria-hidden className="shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1"><span className="block truncate text-base leading-6 text-ink-100">{path.split('/').pop()}</span>{path.includes('/') && <span className="block truncate text-[13px] leading-5 text-ink-400">{path.slice(0, path.lastIndexOf('/'))}</span>}</span>
        </button></li>
      ))}
      {served.map((item) => (
        <li key={item.id}><button type="button" onPointerDown={hold} onClick={() => insert(at.from, serverResourceToken(item))} className={`${ROW} !flex-row !items-center !justify-start gap-3`}>
          <Server size={18} aria-hidden className="shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1"><span className="block truncate text-base leading-6 text-ink-100">{item.displayName}</span><span className="block truncate text-[13px] leading-5 text-ink-400">From {item.parentPath}</span></span>
        </button></li>
      ))}
      {files?.word === at.word && !files.paths.length && !served.length && <li className="px-3 py-2 text-sm text-ink-400">{resources.length ? 'No file or resource is called that.' : 'No file is called that.'}</li>}
    </ul>
  ) : null;

  return { list, open, commands, setCaret };
}
