/**
 * Seeds one real-looking design for the panels check: the landing sample, written to the state folder the server reads.
 * Run with CODOPTIC_STATE_DIR set to a temporary folder. Prints the design id on its own line.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildSample } from '../../lib/codesign/samples/build';
import { SAMPLES } from '../../lib/codesign/samples';

const state = process.env.CODOPTIC_STATE_DIR;
if (!state) throw new Error('Set CODOPTIC_STATE_DIR to a temporary folder first.');
const sample = SAMPLES.find((s) => s.id === (process.argv[2] ?? 'landing')) ?? SAMPLES[1]!;
const { design } = buildSample(sample);
const id = randomBytes(8).toString('hex');
const dir = path.join(state, 'designs', id);
mkdirSync(path.join(dir, 'assets'), { recursive: true });
writeFileSync(path.join(dir, 'design.json'), JSON.stringify({ ...design, id, revision: 1 }));
console.log(id);
