import { createHash } from 'node:crypto';

/** How a phone names a project. The folder's path stays on the Mac. */
export const projectIdOf = (root: string): string => createHash('sha256').update(root).digest('hex').slice(0, 16);
