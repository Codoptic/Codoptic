import path from 'node:path';
import { isLibraryPath } from './limits';
import type { Scan } from './scan';

/** Frameworks and runtimes an app is likely to name in its dependencies. The list only labels; it decides nothing. */
const FRAMEWORKS = [
  'electron', 'react', 'react-dom', 'vue', 'svelte', 'solid-js', 'next', 'vite', '@angular/core', 'preact', 'lit',
  'three', 'monaco-editor', 'express', 'fastify', 'hono', '@trpc/server', 'tailwindcss', 'zustand', 'redux',
  '@reduxjs/toolkit', '@xterm/xterm', 'xterm', 'better-sqlite3', 'ws', 'socket.io', 'drizzle-orm', 'prisma', 'ai',
];

export interface AppOverview {
  name?: string;
  version?: string;
  /** The app's root, relative to the target (for an .app, the folder holding its app.asar). */
  root: string;
  main?: string;
  renderer: string[];
  preload: string[];
  folders: Array<{ name: string; bytes: number; files: number }>;
  frameworks: string[];
  dependencyCount: number;
  libraries: number;
}

function under(root: string, memberPath: string): string | null {
  if (!root) return memberPath;
  return memberPath.startsWith(`${root}/`) ? memberPath.slice(root.length + 1) : null;
}

/** What the app itself is, from the shallowest package.json of its own code, and its own files by folder. */
export function appOverview(scan: Scan): AppOverview {
  const manifest = [...scan.manifests].sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0];
  const root = manifest ? path.posix.dirname(manifest.path) : '';
  const rootPath = root === '.' ? '' : root;
  const own = scan.members.filter((m) => !isLibraryPath(m.path));
  const folderSizes = new Map<string, { bytes: number; files: number }>();
  for (const member of own) {
    const rel = under(rootPath, member.path);
    if (rel === null) continue;
    const parts = rel.split('/');
    const name = parts.length > 1 ? parts[0] ?? '' : '(top level)';
    const entry = folderSizes.get(name) ?? { bytes: 0, files: 0 };
    entry.bytes += member.size;
    entry.files += 1;
    folderSizes.set(name, entry);
  }
  const relOf = (p: string): string | null => under(rootPath, p);
  const renderer = own.map((m) => relOf(m.path)).filter((p): p is string => p !== null && /\.html?$/i.test(p)).slice(0, 5);
  const preload = own.map((m) => relOf(m.path)).filter((p): p is string => p !== null && /preload[^/]*\.(c|m)?js$/i.test(p)).slice(0, 5);
  const deps = manifest?.deps ?? [];
  return {
    name: manifest?.name,
    version: manifest?.version,
    root: rootPath || '.',
    main: manifest?.main,
    renderer,
    preload,
    folders: [...folderSizes.entries()]
      .map(([name, value]) => ({ name, ...value }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 12),
    frameworks: FRAMEWORKS.filter((f) => deps.includes(f)),
    dependencyCount: deps.length,
    libraries: scan.facts.filter((f) => f.kind === 'library').length,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Skip reasons with their numbers removed, counted once each. The overview shows these; answers do not repeat them. */
export function skipCounts(scan: Scan): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const s of scan.skipped) {
    const reason = s.reason.replace(/\d+(?! MB)/g, 'N');
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}
