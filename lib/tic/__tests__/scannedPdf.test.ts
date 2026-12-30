import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { composeMessage } from '../attachments';
import { renderToPdf, findSoffice } from '@/lib/documents/render';

const PICTURE = path.resolve(__dirname, '../../../../../codoptic-agent-bench/docs-samples/sample-picture-ember.png');

describe('a scanned PDF is read from its pictures, and the message says so', () => {
  it('draws each page as a picture, reads it with the local picture reader, and says it came from a picture', async () => {
    if (!(await findSoffice())) return;
    const rendered = await renderToPdf(PICTURE);
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    const seen: Array<{ bytes: number; type: string }> = [];
    const out = await composeMessage('tic_scan', 'What is on this?', [{ name: 'scan.pdf', data: rendered.pdf.toString('base64') }], {
      via: 'mac',
      describe: async (bytes, type) => {
        seen.push({ bytes: bytes.length, type });
        return 'Invented figures in a grid: 42 and 7.';
      },
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]!.type).toBe('image/png');
    expect(out.text).toContain('read from a picture, not from text');
    expect(out.text).toContain('Invented figures in a grid: 42 and 7.');
  }, 240_000);

  it('says the picture reader is not running, rather than sending the page to a cloud model', async () => {
    if (!(await findSoffice())) return;
    const rendered = await renderToPdf(PICTURE);
    if (!rendered.ok) return;
    const out = await composeMessage('tic_scan2', '', [{ name: 'scan2.pdf', data: rendered.pdf.toString('base64') }], { via: 'mac', describe: async () => null });
    expect(out.text).toContain('the model on this Mac that reads pictures is not running');
  }, 240_000);
});
