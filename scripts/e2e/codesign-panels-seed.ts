/**
 * Seeds one real-looking design for the panels check: the landing sample, written to the state folder the server reads.
 * Run with CODOPTIC_STATE_DIR set to a temporary folder. Prints the design id on its own line.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildSample } from '../../lib/codesign/samples/build';
import { SAMPLES } from '../../lib/codesign/samples';

const state = process.env.CODOPTIC_STATE_DIR;
if (!state) throw new Error('Set CODOPTIC_STATE_DIR to a temporary folder first.');
const sample = SAMPLES.find((s) => s.id === (process.argv[2] ?? 'landing')) ?? SAMPLES[1]!;
const { design } = buildSample(sample);
/** A small real PNG (a warm gradient), so the picture loads and no broken image shows. */
function png(w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const at = y * (w * 3 + 1) + 1 + x * 3;
      raw[at] = 200 + Math.round((55 * x) / w);
      raw[at + 1] = 150 + Math.round((40 * y) / h);
      raw[at + 2] = 90;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// A picture for the Picture group to show (the sample has none): one image with alt text, placed in the first board.
const board = design.boards[0]!;
const assetId = 'loafpic';
const pictureFile = `${assetId}.png`;
const pictureDesign = { ...design, assets: { ...design.assets, [assetId]: { file: pictureFile, mime: 'image/png', name: 'Loaf photo', w: 240, h: 160 } } };
board.root.children.push({ id: 'ld-pic', tag: 'img', name: 'Loaf photo', style: { width: '120px', height: '80px' }, attrs: { alt: 'A loaf on a board', src: `asset:${assetId}` }, children: [] } as never);
const id = randomBytes(8).toString('hex');
const dir = path.join(state, 'designs', id);
mkdirSync(path.join(dir, 'assets'), { recursive: true });
writeFileSync(path.join(dir, 'assets', pictureFile), png(240, 160));
writeFileSync(path.join(dir, 'design.json'), JSON.stringify({ ...pictureDesign, id, revision: 1 }));
console.log(id);
