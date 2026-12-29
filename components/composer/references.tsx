'use client';

/**
 * A `/skill` or command and a tool server's tool or resource, written in a message as plain words, shown as a blue link
 * with its symbol. The words are only dressed for reading; the message itself is unchanged.
 */

import { Plug, Zap } from 'lucide-react';
import type { ReactNode } from 'react';

export interface ReferenceNames {
  commands: readonly string[];
  servers?: readonly string[];
}

export type ReferenceKind = 'command' | 'tool';
const PREFIX = '#ref-';
const REFERENCE = /(?<=^|\s)(?:\/([a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*)?)(?=$|[\s.,;:!?)])|mcp__[\w-]+?__[\w-]*\w|@([\w.-]+):[^\s,;]*[^\s,;.!?)])/g;

interface MdNode { type: string; value?: string; url?: string; children?: MdNode[] }

/** A remark plugin. Code and existing links are left alone. */
export function remarkReferences({ commands, servers = [] }: ReferenceNames) {
  const known = new Set(commands);
  const tools = new Set(servers);
  const split = (value: string): MdNode[] => {
    const parts: MdNode[] = [];
    let from = 0;
    for (const match of value.matchAll(REFERENCE)) {
      const [words, command, server] = match;
      // A plugin's skill carries its plugin's name, which no path or sentence does, so it counts even once removed.
      if (command !== undefined && !known.has(command) && !command.includes(':')) continue;
      if (server !== undefined && !tools.has(server)) continue;
      if (match.index > from) parts.push({ type: 'text', value: value.slice(from, match.index) });
      parts.push({ type: 'link', url: `${PREFIX}${command === undefined ? 'tool' : 'command'}:${command ?? words}`, children: [{ type: 'text', value: words }] });
      from = match.index + words.length;
    }
    if (!parts.length) return [{ type: 'text', value }];
    if (from < value.length) parts.push({ type: 'text', value: value.slice(from) });
    return parts;
  };
  const walk = (node: MdNode) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap((child) => (child.type === 'text' ? split(child.value ?? '') : (walk(child), [child])));
  };
  return () => (tree: unknown) => walk(tree as MdNode);
}

export function referenceOf(href: string): { kind: ReferenceKind; name: string } | null {
  const found = /^#ref-(command|tool):(.+)$/.exec(href);
  return found ? { kind: found[1] as ReferenceKind, name: decodeURIComponent(found[2]!) } : null;
}

export function ReferenceChip({ kind, children, onOpen }: { kind: ReferenceKind; children: ReactNode; onOpen?: () => void }) {
  const Icon = kind === 'command' ? Zap : Plug;
  const look = 'inline-flex max-w-full items-baseline gap-0.5 align-baseline font-medium text-accent [overflow-wrap:anywhere]';
  const inner = (
    <>
      <Icon size={13} aria-hidden className="shrink-0 self-center" />
      {children}
    </>
  );
  return onOpen ? (
    <button type="button" data-reference={kind} className={`${look} rounded hover:underline`} title={kind === 'command' ? 'Skill or command' : 'Tool server'} onClick={onOpen}>{inner}</button>
  ) : (
    <span data-reference={kind} className={look} title={kind === 'command' ? 'Skill or command' : 'Tool server'}>{inner}</span>
  );
}
