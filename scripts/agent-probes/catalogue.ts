/** Every probe, in id order. The files below hold them by group; this is the list the runner uses. */
import { PROBES } from './probes';
import { PROBES_B } from './probesB';
import { PROBES_C } from './probesC';
import { PROBES_D } from './probesD';
import type { Probe } from './probes';

const GROUPS: Probe[][] = [PROBES, PROBES_B, PROBES_C, PROBES_D];

export const ALL_PROBES: Probe[] = GROUPS.flat().sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

export function findProbeAnywhere(id: string): Probe | undefined {
  return ALL_PROBES.find((probe) => probe.id === id);
}
