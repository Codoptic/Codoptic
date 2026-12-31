import type { Reference } from '@/lib/costudio/types';

/** The name of a reference's kind. A person kind also covers a cat or a boat in a story, so it reads "person or character". */
export function kindLabel(kind: Reference['kind']): string {
  if (kind === 'person') return 'person or character';
  return kind;
}
