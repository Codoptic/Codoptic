import { describe, expect, it } from 'vitest';
import { coerceToolInput, foreignWriteRefusal, mapForeignToolCall, parseLooseJson, rebasePath, rebaseToolPaths } from '../inputCoercion';

const schema = { properties: { edits: { type: 'array' }, path: { type: 'string' }, startLine: { type: 'number' }, force: { type: 'boolean' }, opts: { type: 'object' } } };

describe('coerceToolInput', () => {
  it('parses a JSON-encoded array argument', () => {
    const out = coerceToolInput({ edits: '[{"path":"a.ts","search":"x","replace":"y","reason":"r"}]' }, schema);
    expect(out.edits).toEqual([{ path: 'a.ts', search: 'x', replace: 'y', reason: 'r' }]);
  });

  it('parses numbers, booleans and objects given as strings', () => {
    expect(coerceToolInput({ startLine: '12', force: 'true', opts: '{"a":1}' }, schema)).toEqual({ startLine: 12, force: true, opts: { a: 1 } });
  });

  it('never touches string-typed fields, even when they look like JSON', () => {
    const input = { path: '[1,2]' };
    expect(coerceToolInput(input, schema)).toBe(input);
  });

  it('leaves invalid or wrong-shaped JSON alone for the tool to report', () => {
    expect(coerceToolInput({ edits: '[{broken' }, schema).edits).toBe('[{broken');
    expect(coerceToolInput({ edits: '{"a":1}' }, schema).edits).toBe('{"a":1}');
  });

  it('returns the same object when nothing changes', () => {
    const input = { edits: [{ path: 'a' }] };
    expect(coerceToolInput(input, schema)).toBe(input);
  });
});

describe('coerceToolInput repairs the near-miss JSON models send (bench: 9 failed create_files calls in 90 runs)', () => {
  const filesSchema = { properties: { files: { type: 'array' } } };

  it('doubles a backslash that JSON does not allow, so a regex in the file content survives', () => {
    // The model wrote a single backslash before d and before the dot: invalid as JSON, clear in intent. \n is a real newline escape.
    const broken = String.raw`[{"path":"a.mjs","content":"const r = /\d+\.\d/;\n","reason":"r"}]`;
    expect(() => JSON.parse(broken)).toThrow();
    const out = coerceToolInput({ files: broken }, filesSchema);
    expect(Array.isArray(out.files)).toBe(true);
    expect((out.files as Array<{ content: string }>)[0]?.content).toBe('const r = /\\d+\\.\\d/;\n');
  });

  it('leaves a correctly escaped backslash alone while fixing the bad one beside it', () => {
    // \\d is a valid escaped backslash followed by d; \w is not valid JSON and is doubled.
    const mixed = String.raw`[{"path":"a.mjs","content":"/\\d+/ and /\w+/","reason":"r"}]`;
    const out = coerceToolInput({ files: mixed }, filesSchema);
    expect((out.files as Array<{ content: string }>)[0]?.content).toBe('/\\d+/ and /\\w+/');
  });

  it('keeps the first complete value when something trails it', () => {
    const trailing = coerceToolInput({ files: '[{"path":"a.mjs","content":"x","reason":"r"}],' }, filesSchema);
    expect(trailing.files).toEqual([{ path: 'a.mjs', content: 'x', reason: 'r' }]);
    const angle = coerceToolInput({ files: '[{"path":"a.mjs","content":"x","reason":"r"}]>' }, filesSchema);
    expect(angle.files).toEqual([{ path: 'a.mjs', content: 'x', reason: 'r' }]);
  });

  it('does not invent a value from text that is cut off or not JSON at all', () => {
    expect(coerceToolInput({ files: '[{"path":"a.mjs","content":"unfinished' }, filesSchema).files).toBe('[{"path":"a.mjs","content":"unfinished');
    expect(coerceToolInput({ files: '[{broken' }, filesSchema).files).toBe('[{broken');
  });

  it('does not repair into a different type than the schema asks for', () => {
    expect(coerceToolInput({ files: '{"a":1},' }, filesSchema).files).toBe('{"a":1},');
  });
});

describe('rebaseToolPaths', () => {
  const root = '/Users/me/proj';
  it('strips the project root and invented sandbox roots', () => {
    expect(rebasePath('/Users/me/proj/src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/Users/me/proj', root)).toBe('.');
    expect(rebasePath('/workspace/src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/workspace', root)).toBe('.');
    expect(rebasePath('/testbed/pkg/x.py', root)).toBe('pkg/x.py');
  });
  it('leaves relative paths and unrelated absolute paths alone', () => {
    expect(rebasePath('src/a.ts', root)).toBe('src/a.ts');
    expect(rebasePath('/etc/passwd', root)).toBe('/etc/passwd');
    expect(rebasePath('/Users/me/proj2/a.ts', root)).toBe('/Users/me/proj2/a.ts');
  });
  it('rewrites paths nested in edits and files, and only under path-like keys', () => {
    const out = rebaseToolPaths({ edits: [{ path: '/workspace/a.ts', search: '/workspace/keep', replace: 'x' }], cwd: '/workspace/sub' }, root);
    expect(out).toEqual({ edits: [{ path: 'a.ts', search: '/workspace/keep', replace: 'x' }], cwd: 'sub' });
  });
  it('returns the same object when nothing changes', () => {
    const input = { path: 'src/a.ts' };
    expect(rebaseToolPaths(input, root)).toBe(input);
  });
});

describe('mapForeignToolCall', () => {
  it('maps tool names from other agents onto ours', () => {
    expect(mapForeignToolCall('write', { path: 'a.mjs', content: 'x' })).toEqual({
      name: 'create_files',
      input: { files: [{ path: 'a.mjs', content: 'x', reason: undefined }] },
    });
    expect(mapForeignToolCall('Bash', { command: 'npm test' })).toMatchObject({ name: 'run_command', input: { command: 'npm test' } });
    expect(mapForeignToolCall('Read', { file_path: 'src/a.ts' })).toMatchObject({ name: 'read_file', input: { path: 'src/a.ts' } });
    expect(mapForeignToolCall('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' })).toEqual({
      name: 'edit_file',
      input: { edits: [{ path: 'a.ts', search: 'x', replace: 'y', reason: 'Code edit' }] },
    });
    expect(mapForeignToolCall('Grep', { pattern: 'foo' })).toMatchObject({ name: 'search_text', input: { query: 'foo' } });
    expect(mapForeignToolCall('LS', {})).toMatchObject({ name: 'list_files', input: { path: '.' } });
    expect(mapForeignToolCall('NotebookEdit', { notebook_path: 'a.ipynb', cell_number: 1, new_source: 'print(2)', edit_mode: 'replace' })).toEqual({
      name: 'edit_notebook',
      input: { path: 'a.ipynb', do: 'replace', cell: 1, cell_id: undefined, source: 'print(2)', cellType: undefined },
    });
    expect(mapForeignToolCall('NotebookEdit', { notebook_path: 'a.ipynb', cell_id: 'abc', new_source: 'print(3)', edit_mode: 'replace' })).toMatchObject({
      name: 'edit_notebook',
      input: { path: 'a.ipynb', cell_id: 'abc', source: 'print(3)' },
    });
  });

  it('wraps a flat create_files call and leaves our own calls alone', () => {
    expect(mapForeignToolCall('create_files', { path: 't.mjs', content: 'ok' })).toEqual({
      name: 'create_files',
      input: { files: [{ path: 't.mjs', content: 'ok', reason: undefined }] },
    });
    const own = { edits: [{ path: 'a', search: 'b', replace: 'c' }] };
    expect(mapForeignToolCall('edit_file', own)).toEqual({ name: 'edit_file', input: own });
    expect(mapForeignToolCall('read_file', { path: 'a' })).toEqual({ name: 'read_file', input: { path: 'a' } });
  });
});

describe('coerceToolInput closes an array that lacks only its final bracket (re-bench sys7)', () => {
  const schema = { properties: { files: { type: 'array' } } };

  it('accepts a files array whose every element is complete', () => {
    const text = '[{"path": "SPEC.md", "content": "## 6. Backend\\n\\nExported also: `nearestBands(target)`.\\n", "reason": "spec"}';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', content: '## 6. Backend\n\nExported also: `nearestBands(target)`.\n', reason: 'spec' }] });
  });

  it('guesses nothing when an element or a string is cut off', () => {
    for (const text of ['[{"path": "a.md", "content": "cut of', '[{"path": "a.md", "content": "done"', '[{"path": "a.md", "content": "x"}, {"path": "b']) {
      expect(coerceToolInput({ files: text }, schema)).toEqual({ files: text });
    }
  });

  it('counts brackets inside strings as text', () => {
    const text = '[{"path": "a.js", "content": "const re = /[{]/;\\nconst a = [1, 2;"}';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'a.js', content: 'const re = /[{]/;\nconst a = [1, 2;' }] });
  });

  it('closes nothing in a reply cut off at the output limit, where elements may be missing', () => {
    const text = '[{"path": "a.ts", "content": "x"}, {"path": "b.ts", "content": "y"}';
    expect(coerceToolInput({ files: text }, schema, { cutOff: true })).toEqual({ files: text });
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'a.ts', content: 'x' }, { path: 'b.ts', content: 'y' }] });
  });
});

describe('coerceToolInput escapes raw control characters inside strings (re-bench sys8)', () => {
  const schema = { properties: { files: { type: 'array' } } };
  it('reads a files array whose content has raw line breaks and tabs', () => {
    const text = '[\n  {\n    "path": "SPEC.md",\n    "content": "# Spec\n\n\tindented\n"\n  }\n]';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', content: '# Spec\n\n\tindented\n' }] });
  });
  it('closes a content string that stops at the end of a line, and refuses one cut mid-line', () => {
    const text = '[\n  {\n    "path": "SPEC.md",\n    "content": "# Spec\n\nnever closed\n';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', content: '# Spec\n\nnever closed\n' }] });
    const midLine = '[\n  {\n    "path": "SPEC.md",\n    "content": "# Spec\n\nnever clo';
    expect(coerceToolInput({ files: midLine }, schema)).toEqual({ files: midLine });
  });
});

describe('coerceToolInput repairs flags written after an object closed (re-bench sys10)', () => {
  const schema = { properties: { files: { type: 'array' } } };
  it('puts the pairs back inside the object', () => {
    const text = '[{"path": "SPEC.md", "content": "# Spec\n\nLine.\n", "reason": "part 1"}, "more": true}]';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', content: '# Spec\n\nLine.\n', reason: 'part 1', more: true }] });
  });
  it('leaves a string that parses as sent alone, even when its content looks like the slip', () => {
    const text = '[{"path": "a.md", "content": "}, \\"more\\": true}"}]';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'a.md', content: '}, "more": true}' }] });
  });
});

describe('a flat edit_file call', () => {
  it('becomes one edit when it has both search and replace, and is left alone without replace', async () => {
    const { mapForeignToolCall } = await import('../inputCoercion');
    expect(mapForeignToolCall('edit_file', { path: 'a.ts', search: 'x', replace: 'y' })).toEqual({ name: 'edit_file', input: { edits: [{ path: 'a.ts', search: 'x', replace: 'y', reason: 'Code edit' }] } });
    expect(mapForeignToolCall('edit_file', { path: 'a.ts', search: 'x' })).toEqual({ name: 'edit_file', input: { path: 'a.ts', search: 'x' } });
  });
});

describe('coerceToolInput closes a value that stops inside its last string (re-bench sys10)', () => {
  const schema = { properties: { files: { type: 'array' } } };
  const text = '[{"path": "SPEC.md", "reason": "part 1", "content": "# Spec\n\nThe id can never be chosen from the body.\n';
  it('in a reply that ended normally, takes the text as sent', () => {
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', reason: 'part 1', content: '# Spec\n\nThe id can never be chosen from the body.\n' }] });
  });
  it('not in a reply cut off at the output limit', () => {
    expect(coerceToolInput({ files: text }, schema, { cutOff: true })).toEqual({ files: text });
  });
});

describe('coerceToolInput reads a bare quote inside a string as text (re-bench sys11)', () => {
  const schema = { properties: { files: { type: 'array' } } };
  it('keeps the quote in the content when the JSON cannot go on after it', () => {
    const text = '[{"path": "SPEC.md", "content": "1 point per sentence; real section has 10 items."\n\n### Module: diagram.js\nSays "hi", then stops.\n", "reason": "spec"}, "more": true}]';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'SPEC.md', content: '1 point per sentence; real section has 10 items."\n\n### Module: diagram.js\nSays "hi", then stops.\n', reason: 'spec', more: true }] });
  });
  it('changes nothing in valid JSON', () => {
    const text = '[{"path": "a.md", "content": "a \\"quoted\\" word"}, {"path": "b.md", "content": "x"}]';
    expect(coerceToolInput({ files: text }, schema)).toEqual({ files: [{ path: 'a.md', content: 'a "quoted" word' }, { path: 'b.md', content: 'x' }] });
  });
});

describe('near misses that used to cost turns (re-bench nothink-dls-2)', () => {
  const schema = { properties: { path: { type: 'string' }, startLine: { type: 'number' }, limit: { type: 'number' } } };
  it('gives a name that differs only in case or separators its proper spelling, and leaves the rest alone', () => {
    expect(coerceToolInput({ path: 'a.ts', startline: '116', limit: 22 }, schema)).toEqual({ path: 'a.ts', startLine: 116, limit: 22 });
    expect(coerceToolInput({ start_line: 3 }, schema)).toEqual({ startLine: 3 });
    expect(coerceToolInput({ startLine: 1, startline: 9, other: true }, schema)).toEqual({ startLine: 1, startline: 9, other: true });
  });
  it('sends a call to the tool its arguments belong to', () => {
    expect(mapForeignToolCall('grep_artifact', { path: 'a.ts', query: 'pool' })).toEqual({ name: 'search_text', input: { path: 'a.ts', query: 'pool', mode: 'content' } });
    expect(mapForeignToolCall('grep_artifact', { artifactId: 'artifact:1', path: 'a.ts' }).name).toBe('grep_artifact');
    expect(mapForeignToolCall('todo_update', { todos: '[]' }).name).toBe('todo_write');
    expect(mapForeignToolCall('todo_update', { id: '1', done: true }).name).toBe('todo_update');
  });
});

it('runs a command meant for an invented sandbox folder in the project (re-bench lean-writer-1), and leaves real folders alone', () => {
  const command = (value: string) => rebaseToolPaths({ command: value }, '/Users/me/my app').command;
  expect(command('cd /workspace && npm test')).toBe("cd '/Users/me/my app' && npm test");
  expect(command('cd "/testbed/client" && npm test')).toBe("cd '/Users/me/my app/client' && npm test");
  expect(command('cd "/workspace/my-app/client" && ls')).toBe("cd '/Users/me/my app/my-app/client' && ls");
  expect(rebaseToolPaths({ command: 'cd /workspace/demo/api && ls' }, '/Users/me/demo').command).toBe("cd '/Users/me/demo/api' && ls");
  expect(command('cd /tmp && ls')).toBe('cd /tmp && ls');
  expect(command('echo /workspace')).toBe('echo /workspace');
});

describe('a single edit sent flat', () => {
  it('keeps the wish to replace every match, however it is written', () => {
    const edit = (input: Record<string, unknown>, name = 'edit_file') => (mapForeignToolCall(name, input).input.edits as Array<Record<string, unknown>>)[0];
    expect(edit({ path: 'a', search: 'x', replace: 'y', replaceAll: 'True' })).toMatchObject({ replaceAll: 'True' });
    expect(edit({ file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true }, 'Edit')).toMatchObject({ replaceAll: true });
    expect(edit({ path: 'a', search: 'x', replace: 'y' })).not.toHaveProperty('replaceAll');
  });
});

describe('a required argument under a form of its own name', () => {
  const one = (type: string, name: string) => ({ properties: { [name]: { type }, maxChars: { type: 'number' } }, required: [name] });
  it('is given the name the tool uses', () => {
    expect(coerceToolInput({ id: 'artifact:x' }, one('string', 'artifactId'))).toEqual({ artifactId: 'artifact:x' });
    expect(coerceToolInput({ edit: '[{"search":"a","replace":"b"}]' }, one('array', 'edits'))).toEqual({ edits: [{ search: 'a', replace: 'b' }] });
    expect(coerceToolInput({ urls: '["https://example.com/a"]', maxChars: '9' }, one('string', 'url'))).toEqual({ url: 'https://example.com/a', maxChars: 9 });
  });
  it('is not guessed from an unrelated name, from two that fit, or from a list of several', () => {
    expect(coerceToolInput({ explanation: 'rm -rf x' }, one('string', 'command'))).toEqual({ explanation: 'rm -rf x' });
    expect(coerceToolInput({ url1: 'a', url2: 'b' }, one('string', 'url'))).toEqual({ url1: 'a', url2: 'b' });
    expect(coerceToolInput({ urls: ['a', 'b'] }, one('string', 'url'))).toEqual({ urls: ['a', 'b'] });
  });
  it('sends a file tool pointed at saved output to the tool for saved output', () => {
    expect(mapForeignToolCall('search_text', { path: 'artifact:r:docs:1', query: 'x' })).toEqual({ name: 'grep_artifact', input: { artifactId: 'artifact:r:docs:1', pattern: 'x' } });
    expect(mapForeignToolCall('read_file', { path: 'artifact:r:docs:1' }).name).toBe('read_artifact');
  });
});

describe('a foreign write call never creates or blanks a file by accident (tools-1)', () => {
  it('accepts well-known content aliases where the name is unambiguous', () => {
    expect(mapForeignToolCall('write_file', { path: 'src/app.ts', body: 'export const x = 1;\n' })).toMatchObject({
      name: 'create_files',
      input: { files: [{ path: 'src/app.ts', content: 'export const x = 1;\n' }] },
    });
    expect(mapForeignToolCall('create_file', { path: 'a.txt', file_text: 'hi' })).toMatchObject({
      name: 'create_files',
      input: { files: [{ path: 'a.txt', content: 'hi' }] },
    });
  });

  it('refuses, naming content, when no content argument arrives under a known name', () => {
    const refusal = foreignWriteRefusal('write_file', { path: 'src/app.ts', payload: 'export const x = 1;\n' });
    expect(refusal).toMatch(/content/);
    expect(refusal).toMatch(/write_file/);
    expect(foreignWriteRefusal('write', { path: 'src/app.ts' })).toMatch(/content/);
  });

  it('still allows an explicitly empty string to create an empty file', () => {
    expect(foreignWriteRefusal('write', { path: 'empty.txt', content: '' })).toBeNull();
    expect(mapForeignToolCall('write', { path: 'empty.txt', content: '' })).toMatchObject({ input: { files: [{ path: 'empty.txt', content: '' }] } });
  });

  it('does not refuse a call that carries its content, nor a tool that is not a write', () => {
    expect(foreignWriteRefusal('write', { path: 'a.ts', content: 'x' })).toBeNull();
    expect(foreignWriteRefusal('read_file', { path: 'a.ts' })).toBeNull();
    expect(foreignWriteRefusal('create_files', { files: [] })).toBeNull();
  });
});

describe('parseLooseJson repairs trailing commas but never changes string content (tools-3)', () => {
  it('drops a comma that sits directly before a closing bracket or brace', () => {
    expect(parseLooseJson('[{"path":"a.ts","content":"x\\n",}]')).toEqual([{ path: 'a.ts', content: 'x\n' }]);
    expect(parseLooseJson('[{"path":"a.ts","content":"x\\n"},]')).toEqual([{ path: 'a.ts', content: 'x\n' }]);
  });

  it('leaves commas and brackets inside a string value exactly as written', () => {
    const parsed = parseLooseJson('[{"path":"a.ts","content":"f(a,]b,}\\n",}]');
    expect(parsed).toEqual([{ path: 'a.ts', content: 'f(a,]b,}\n' }]);
  });

  it('still refuses single-quoted JSON, which cannot be repaired without guessing at quotes inside values', () => {
    expect(parseLooseJson("[{'path':'a.ts','content':'x'}]")).toBeUndefined();
  });
});
