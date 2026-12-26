'use client';

import { useEffect } from 'react';
import { getProjectsUpdatedAt, readStoredProjects } from '@/lib/state/projectStorage';

const BROWSER = 'codoptic:browser-id';
const LOOK_MS = 30_000;
const FIRST_LOOK_MS = 4_000;

const browserId = () => {
  let id = localStorage.getItem(BROWSER);
  if (!id) localStorage.setItem(BROWSER, (id = crypto.randomUUID()));
  return id;
};

/** Hands the saved diagrams to this Mac's own server when they change, so a paired phone can look at them. The server drops them while phone access is off. */
export function ShareWithPhone() {
  useEffect(() => {
    let sent = -1;
    let stopped = false;
    const look = async () => {
      const at = getProjectsUpdatedAt();
      const projects = readStoredProjects();
      // Never written here: there is nothing to say, and nothing to clear.
      if (stopped || at === sent || (!projects.length && !at)) return;
      const diagrams = projects.slice(0, 200).map(({ id, name, createdAt, dsl, multiLayer }) => ({
        id: id.slice(0, 200), name: name.slice(0, 200), createdAt,
        pages: (multiLayer ? [{ name: 'Overview', dsl: multiLayer.overview.dsl }, ...multiLayer.layers.slice(0, 39).map((layer) => ({ name: layer.name.slice(0, 200), dsl: layer.dsl }))] : [{ name: 'Diagram', dsl }]).map((page) => ({ ...page, dsl: page.dsl.slice(0, 200_000) })),
      }));
      const answer = await fetch('/api/remote/diagrams', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ browser: browserId(), diagrams }) }).then((res) => (res.ok ? res.json() : null), () => null);
      // Off: asked again at the next look, so turning phone access on later is enough.
      if (answer?.on) sent = at;
    };
    const first = setTimeout(() => void look(), FIRST_LOOK_MS);
    const timer = setInterval(() => void look(), LOOK_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return null;
}
