'use client';

import { ChevronRight, Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PhoneProject } from '@/lib/remote/types';

const SHORT = 4;

/** The projects on this Mac, last used first. Opening one shows its files, git and terminal. */
export function Projects({ onOpen }: { onOpen: (project: PhoneProject) => void }) {
  const [list, setList] = useState<PhoneProject[] | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    fetch('/api/phone/projects').then((answer) => (answer.ok ? answer.json() : null)).then((value: { projects?: PhoneProject[] } | null) => setList(value?.projects ?? []), () => setList([]));
  }, []);
  if (!list?.length) return null;
  return (
    <section aria-labelledby="projects" className="space-y-3">
      <h2 id="projects" className="text-base font-semibold text-ink-100">Projects</h2>
      <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
        {(all ? list : list.slice(0, SHORT)).map((project) => (
          <li key={project.id}>
            <button type="button" onClick={() => onOpen(project)} className="flex min-h-14 w-full items-center gap-3.5 px-4 text-left active:bg-ink-850">
              <Folder size={20} aria-hidden className="shrink-0 text-ink-400" />
              <span className="min-w-0 flex-1 py-2"><span className="block truncate text-base leading-6 text-ink-100">{project.name}</span><span className="block truncate text-sm leading-5 text-ink-400">{project.folder}</span></span>
              <ChevronRight size={20} aria-hidden className="shrink-0 text-ink-500" />
            </button>
          </li>
        ))}
      </ul>
      {!all && list.length > SHORT && <button type="button" onClick={() => setAll(true)} className="min-h-11 text-[15px] font-medium text-accent">All {list.length} projects</button>}
    </section>
  );
}
