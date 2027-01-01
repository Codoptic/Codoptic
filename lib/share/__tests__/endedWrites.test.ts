import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveShare } from '@/lib/share/serve';
import { appendComment, createLink, createLinkForLiveDesign, endLink, endLinksForDesign, linkFolder, listLinks, openLink, DesignGone, storeComment } from '@/lib/share/store';

const DESIGN = 'e'.repeat(16);
let state: string;
let server: http.Server;
let port = 0;

const snap = (revision = 1) => ({ format: 1 as const, title: 'Made-up board', revision, createdAt: 0, css: '', states: [], boards: [{ id: 'b1', name: 'One', kind: 'screen' as const, w: 100, h: 100, html: '<p>x</p>', play: {} }] });
const designDir = () => path.join(state, 'designs', DESIGN);
const trashDir = () => path.join(state, 'trash-designs', DESIGN);

beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-ended-writes-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(designDir(), { recursive: true });
  writeFileSync(path.join(designDir(), 'design.json'), '{}');
  server = http.createServer((req, res) => void serveShare(req, res, new URL(req.url ?? '/', 'http://x').pathname, req.method ?? 'GET'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('F9 a link is not made for a design that is in the trash', () => {
  it('after the trash hook, creating a link is refused, and the design restored has no link', () => {
    const first = createLink({ designId: DESIGN, snapshot: snap(1), expiry: 'never', now: 1000 });
    expect(openLink(first.record.id, first.key, 1000)).not.toBeNull();
    // Trashing: the design moves away, then its links end (as trashDesign does).
    mkdirSync(path.dirname(trashDir()), { recursive: true });
    renameSync(designDir(), trashDir());
    endLinksForDesign(DESIGN);
    // A create that was still waiting for its copy lands after the trash: it must be refused.
    expect(() => createLinkForLiveDesign({ designId: DESIGN, snapshot: snap(2), expiry: 'never', now: 2000 })).toThrow(DesignGone);
    // Restoring the design does not revive the ended link, and no new link was made.
    renameSync(trashDir(), designDir());
    expect(openLink(first.record.id, first.key, 3000)).toBeNull();
    expect(listLinks(DESIGN).filter((link) => link.endedAt === null)).toHaveLength(0);
  });
});

describe('F8 a comment that arrives after Stop is refused and writes nothing', () => {
  it('stops a link while a comment body is arriving: the comment is refused and no folder comes back', async () => {
    const made = createLink({ designId: DESIGN, snapshot: snap(3), expiry: 'never', now: 4000 });
    const id = made.record.id;
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/d/${id}/comments`, headers: { 'x-share-key': made.key, 'content-type': 'application/json' } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.write('{"text":"');
      setTimeout(() => {
        endLink(id);
        req.end('after stop"}');
      }, 150);
    });
    expect(status).toBe(404);
    expect(existsSync(linkFolder(id))).toBe(false);
  });

  it('appendComment on an ended link returns ended and creates nothing', () => {
    const made = createLink({ designId: DESIGN, snapshot: snap(4), expiry: 'never', now: 5000 });
    endLink(made.record.id);
    const result = storeComment(made.record.id, { id: 'a'.repeat(16), text: 'late', name: 'Visitor', at: 6000 });
    expect(result).toBe('ended');
    expect(existsSync(linkFolder(made.record.id))).toBe(false);
  });
});
