/**
 * Second attack, part A (kills): the child that the test kills with SIGKILL while it writes links, comments and copies.
 * It runs until it is killed. Not a test (no .test suffix).
 */
import { randomBytes } from 'node:crypto';
import { appendComment, createLink, endLink, updateLink } from '@/lib/share/store';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const snap = (n: number): ShareSnapshot => ({ format: 1, title: `T${n}`, revision: n, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 100, h: 100, html: 'x'.repeat(200_000), play: {} }] });
const DESIGN = '5'.repeat(16);
const open: string[] = [];
for (let i = 1; i <= 50; i++) {
  const { record } = createLink({ designId: DESIGN, snapshot: snap(i), expiry: 'never' });
  open.push(record.id);
  appendComment(record.id, { id: randomBytes(8).toString('hex'), text: 'c'.repeat(500), name: 'v', at: Date.now() });
  updateLink(record.id, snap(i + 1000));
  if (open.length > 3) endLink(open.shift()!);
}
