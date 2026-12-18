// @vitest-environment node
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { POST } from '../route';

interface Entry { name: string; data: Buffer; method: 0 | 8; declaredSize?: number }

function crc32(buf: Buffer): number {
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

function buildZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const body = entry.method === 8 ? deflateRawSync(entry.data) : entry.data;
    const size = entry.declaredSize ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt32LE(crc32(entry.data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.method, 10);
    central.writeUInt32LE(crc32(entry.data), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

const upload = (zip: Buffer) => {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(zip)], 'plan.zip'));
  return POST(new Request('http://127.0.0.1/api', { method: 'POST', body: form }));
};

describe('POST /api/code-space/plan-zip', () => {
  it('reads planning and code files from a valid zip', async () => {
    const zip = buildZip([
      { name: 'PLAN.md', data: Buffer.from('# plan'), method: 8 },
      { name: 'src/main.ts', data: Buffer.from('export const a = 1;'), method: 0 },
    ]);
    const res = await upload(zip);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.contextFiles.map((f: { path: string }) => f.path).sort()).toEqual(['PLAN.md', 'src/main.ts']);
  });

  it('does not expand an entry that lies about its uncompressed size (zip bomb)', async () => {
    const zip = buildZip([
      { name: 'PLAN.md', data: Buffer.from('# plan'), method: 0 },
      { name: 'src/bomb.ts', data: Buffer.alloc(8 * 1024 * 1024, 97), method: 8, declaredSize: 100 },
    ]);
    const res = await upload(zip);
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(String(json.error)).toMatch(/larger|buffer|limit|exceed/i);
  });

  it('rejects a non-zip upload with a 400 and a missing file with a 400', async () => {
    expect((await upload(Buffer.from('not a zip'))).status).toBe(400);
    expect((await POST(new Request('http://127.0.0.1/api', { method: 'POST', body: new FormData() }))).status).toBe(400);
  });
});
