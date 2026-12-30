import { describe, expect, it } from 'vitest';
import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { insideFolder } from '../fileActions';
import { locate } from '@/lib/tic/tools/work';
import { tempDir } from './fixtures';

/** The same paths go to Tic's own locate() and to the document rules. Ours must refuse every one Tic refuses. */
describe('document paths are at least as strict as Tic’s own rules', () => {
  it('refuses every path Tic refuses, on the same list, with real links in place', async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await mkdir(path.join(root, 'sub'));
    await mkdir(path.join(root, '.versions'));
    await symlink(outside, path.join(root, 'link-out'));
    await symlink(path.join(root, 'sub'), path.join(root, 'link-in'));
    const list = [
      '', '.', '..', '../x.docx', 'a.docx', './a.docx', 'sub/a.docx', 'sub//a.docx', 'sub/./a.docx',
      'sub/../a.docx', 'sub\\..\\a.docx', '..\\x.docx', '/etc/passwd', '~/notes.docx', '\\share\\x.docx', 'C:/x.docx',
      'a\0b.docx', '.versions', '.versions/a.docx', 'link-out/a.docx', 'link-out', 'link-in/a.docx', 'sub/link-out/x.docx',
      '.env', 'keys/id_rsa', 'secrets.json',
    ];
    const refusedByTic: string[] = [];
    const refusedByOurs: string[] = [];
    for (const input of list) {
      const tic = await locate(root, input);
      const ours = await insideFolder(root, input);
      if (!tic.ok) refusedByTic.push(input);
      if (!ours.ok) refusedByOurs.push(input);
      if (!tic.ok) expect(ours.ok, `Tic refuses "${input}" and ours does not`).toBe(false);
    }
    // Everything Tic accepts that is a plain file inside the folder is accepted by ours too, except links, which ours refuses.
    expect(refusedByTic).toContain('.versions/a.docx');
    expect(refusedByOurs).toEqual(expect.arrayContaining(refusedByTic));
    expect((await insideFolder(root, 'sub/a.docx')).ok).toBe(true);
    expect((await insideFolder(root, 'a.docx')).ok).toBe(true);
    expect((await insideFolder(root, 'link-in/a.docx')).ok).toBe(false);
  });
});
