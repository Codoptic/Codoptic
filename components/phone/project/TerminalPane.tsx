'use client';

import type { PaneProps } from './ProjectScreen';

export function TerminalPane({ project }: PaneProps) {
  return <p className="p-5 text-base text-ink-300">{project.name}</p>;
}
