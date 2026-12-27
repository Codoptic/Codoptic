'use client';

import type { PaneProps } from './ProjectScreen';

export function FilesPane({ project }: PaneProps) {
  return <p className="p-5 text-base text-ink-300">{project.name}</p>;
}
