import { describe, expect, it } from 'vitest';
import { agentMessageText } from '@/lib/code-space/agent/displaySanitizer';
import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';
import { fileChanges } from '../ChangesPane';
import { diffRows } from '../DiffView';

const change = (filePath: string, beforeContent: string, afterContent: string, deleted = false) => ({ filePath, beforeContent, afterContent, deleted, acceptedAt: 1 });

describe('changes of a conversation', () => {
  it('lists a file once, from its first version to its last', () => {
    const [file, ...rest] = fileChanges([], [change('a.js', 'one\n', 'two\n'), change('a.js', 'two\n', 'three\n')]);
    expect(rest).toEqual([]);
    expect(file!.diff).toContain('-one\n+three\n');
  });

  it('leaves out a file that ended as it began, and marks new and deleted ones', () => {
    const files = fileChanges([], [change('same.js', 'x\n', 'y\n'), change('same.js', 'y\n', 'x\n'), change('new.js', '', 'n\n'), change('gone.js', 'g\n', '', true)]);
    expect(files.map((file) => [file.path, file.kind])).toEqual([['new.js', 'new'], ['gone.js', 'deleted']]);
  });

  it('numbers the lines of both versions', () => {
    const rows = diffRows(unifiedDiff('a.js', 'a\nb\nc\n', 'a\nB\nc\n'));
    expect(rows.map((row) => [row.kind, row.old, row.now, row.text])).toEqual([['same', 1, 1, 'a'], ['removed', 2, undefined, 'b'], ['added', undefined, 2, 'B'], ['same', 3, 3, 'c']]);
  });

  it('counts a diff of several files without counting their name lines', () => {
    const both = unifiedDiff('a.js', 'a\n', 'b\n') + unifiedDiff('b.js', 'a\n', 'b\nc\n');
    expect(countChanges(both)).toEqual({ additions: 3, deletions: 2 });
  });
});

describe('agentMessageText', () => {
  it('keeps a long reply whole, with its lists and code', () => {
    const reply = `Plan:\n\n1. First thing\n2. Second thing\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n\nNext steps: ${'more '.repeat(200)}end`;
    expect(agentMessageText(reply)).toBe(reply);
  });

  it('takes a leaked completion call off', () => {
    expect(agentMessageText('attempt_completion(success=true, summary="All done.")')).toBe('All done.');
  });
});
