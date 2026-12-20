import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { invalidateRepositoryFileCache, listRepositoryFiles } from '../repoMap';

// QA M7: search_text finds a symbol in any file, but glob, list_files and repo_map listed only an extension whitelist, so a
// Dart or Lua file could be found by search and then be missing from every other tool.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-universe-'));
});
afterEach(async () => {
  invalidateRepositoryFileCache(root);
  await rm(root, { recursive: true, force: true });
});

describe('the files the tools list', () => {
  it('include the languages search can already find: Dart, Lua, Elixir, Erlang, Haskell, OCaml, Clojure, R, Julia, Zig, Nim, Groovy, Perl, PowerShell, CUDA', async () => {
    await mkdir(path.join(root, 'src'), { recursive: true });
    const names = ['main.dart', 'x.lua', 'a.ex', 'b.exs', 'c.erl', 'd.hs', 'e.ml', 'f.clj', 'g.R', 'h.jl', 'i.zig', 'j.nim', 'k.groovy', 'l.pl', 'm.ps1', 'n.cu', 'o.cxx', 'p.hxx'];
    for (const name of names) await writeFile(path.join(root, 'src', name), 'x\n');
    await writeFile(path.join(root, 'src', 'image.png'), 'not text');
    await writeFile(path.join(root, 'src', 'blob.bin'), 'not text');
    invalidateRepositoryFileCache(root);
    const files = await listRepositoryFiles(root);
    for (const name of names) expect(files, name).toContain(`src/${name}`);
    expect(files).not.toContain('src/image.png');
    expect(files).not.toContain('src/blob.bin');
  });
});
