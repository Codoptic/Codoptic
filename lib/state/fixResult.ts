import { useDiagramStore } from './store';

/** What a fix was asked for. An answer that arrives for anything else must not replace what is on screen. */
export interface FixTarget { dsl: string; projectId: string | null; layer: string }

export function fixTarget(): FixTarget {
  const { dslText, activeProjectId, activeLayer } = useDiagramStore.getState();
  return { dsl: dslText, projectId: activeProjectId, layer: activeLayer };
}

/** Why the fixed text may not be applied, in words for the person. Null when nothing changed since it was asked for. */
export function fixRefusal(asked: FixTarget): string | null {
  const now = fixTarget();
  if (now.projectId !== asked.projectId || now.layer !== asked.layer) return 'You opened another diagram while this one was being fixed, so the fix was not applied. Open the first one and try again.';
  if (now.dsl !== asked.dsl) return 'You edited the diagram while it was being fixed, so your text was kept and the fix was not applied. Try again to fix the new text.';
  return null;
}
