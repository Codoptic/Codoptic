import { describe, expect, it } from 'vitest';
import { unindexedSourceFiles, unindexedSourceNote } from '../languages';

// QA pass 2, search F5: .dart, .lua and others are listed for search and glob but have no symbol grammar, so a map that said
// "1 of 1 source files indexed" for a project with a Dart app hid most of it.

describe('source files the symbol index cannot read', () => {
  it('counts them by extension and leaves out the six indexed languages, data and markup', () => {
    const files = ['lib/main.dart', 'lib/a.dart', 'src/a.ts', 'x.py', 'y.go', 'z.rs', 'README.md', 'package.json', 'style.css', 'app.lua', 'Main.java', 'noext', 'dir.d/file'];
    expect(unindexedSourceFiles(files)).toEqual({ count: 4, byExtension: [['.dart', 2], ['.java', 1], ['.lua', 1]] });
  });

  it('says so in one sentence, and says nothing when every source file has a grammar', () => {
    expect(unindexedSourceNote(['lib/main.dart', 'src/a.ts'])).toMatch(/1 other source file \(\.dart 1\) are in languages without a symbol index/);
    expect(unindexedSourceNote(['src/a.ts', 'b.py'])).toBe('');
  });
});
