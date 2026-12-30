// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseWorkflow } from '../workflowFormat';

const HEAD = `---
name: review-change
description: Review a change from several angles
inputs: target, focus?
---
`;

/** The 1-based line of the nth line containing needle, so expectations never count lines by hand. */
function at(text: string, needle: string, nth = 1): number {
  const hits = text.split('\n').flatMap((line, index) => (line.includes(needle) ? [index + 1] : []));
  if (hits.length < nth) throw new Error(`no line with ${needle}`);
  return hits[nth - 1]!;
}

function errorsOf(text: string): Array<{ line: number; reason: string }> {
  const parsed = parseWorkflow(text);
  if (parsed.ok) throw new Error('expected the file to be refused');
  return parsed.errors;
}

describe('parseWorkflow: a good file', () => {
  it('reads the front matter, the steps in order, their needs, modes and checks', () => {
    const parsed = parseWorkflow(`${HEAD}
## split
- check: list
Split {{input.target}} into files. Return a JSON list of paths.

## security
- needs: split
- each: split
Review {{item}} for security problems.

## combine
- needs: security
Combine {{result.security}}.
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const wf = parsed.workflow;
    expect(wf.name).toBe('review-change');
    expect(wf.description).toBe('Review a change from several angles');
    expect(wf.inputs).toEqual([
      { name: 'target', required: true },
      { name: 'focus', required: false },
    ]);
    expect(wf.steps.map((step) => step.id)).toEqual(['split', 'security', 'combine']);
    const security = wf.steps[1]!;
    expect(security.each).toBe('split');
    expect(security.needs).toEqual(['split']);
    expect(security.usesItem).toBe(true);
    expect(wf.steps[0]!.check).toEqual({ kind: 'list' });
    expect(wf.steps[0]!.mode).toBe('read');
    expect(wf.steps[0]!.inputs).toEqual(['target']);
    expect(wf.steps[2]!.results).toEqual(['security']);
  });

  it('reads a write step with its files, and a review check with its question', () => {
    const parsed = parseWorkflow(`${HEAD}
## rename
- mode: write
- files: src/a.ts, src/b.ts
- check: review: the rename reaches every caller
Rename {{input.target}} everywhere.
`);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const step = parsed.workflow.steps[0]!;
    expect(step.mode).toBe('write');
    expect(step.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(step.check).toEqual({ kind: 'review', what: 'the rename reaches every caller' });
  });

  it('accepts CRLF line endings and a byte order mark', () => {
    const text = `\uFEFF${HEAD.replace(/\n/g, '\r\n')}\r\n## only\r\nSay hello.\r\n`;
    expect(parseWorkflow(text).ok).toBe(true);
  });
});

describe('parseWorkflow: refused files name the line and a plain reason', () => {
  it('refuses a cycle and names the line of the step where it closes', () => {
    const text = `${HEAD}
## a
- needs: b
Do a.

## b
- needs: a
Do b.
`;
    const errors = errorsOf(text);
    expect(errors).toEqual([{ line: at(text, 'needs: a'), reason: 'steps a -> b -> a form a cycle' }]);
  });

  it('refuses a step that needs a step id which does not exist', () => {
    const text = `${HEAD}
## combine
- needs: nowhere
Combine things.
`;
    expect(errorsOf(text)).toEqual([{ line: at(text, 'needs: nowhere'), reason: 'needs "nowhere", which is not a step in this workflow' }]);
  });

  it('refuses a placeholder for an input the workflow does not declare', () => {
    const text = `${HEAD}
## look
Look at {{input.branch}}.
`;
    expect(errorsOf(text)).toEqual([{ line: at(text, 'Look at'), reason: 'uses input "branch", which the workflow does not declare in inputs' }]);
  });

  it('refuses a result that the step does not list in needs', () => {
    const text = `${HEAD}
## first
Find things.

## second
Use {{result.first}}.
`;
    expect(errorsOf(text)).toEqual([{ line: at(text, 'Use {{result'), reason: 'uses the result of "first" but does not list it in needs' }]);
  });

  it('refuses {{item}} in a step that does not repeat over a list', () => {
    const text = `${HEAD}
## lonely
Check {{item}}.
`;
    expect(errorsOf(text)).toEqual([{ line: at(text, 'Check {{item}}'), reason: '{{item}} is only available in a step that repeats over a list (each)' }]);
  });

  it('refuses each on a step whose result is not a list', () => {
    const text = `${HEAD}
## plain
Say hi.

## loop
- each: plain
Repeat {{item}}.
`;
    expect(errorsOf(text)).toEqual([{ line: at(text, '- each: plain'), reason: 'each names "plain", which does not return a list (give it check: list)' }]);
  });

  it('refuses files on a read step, absolute or parent paths, and unknown fields', () => {
    const text = `${HEAD}
## read
- files: src/a.ts
Read it.

## write
- mode: write
- files: /etc/passwd, ../secret
- colour: blue
Write it.
`;
    const files = at(text, '- files: /etc');
    expect(errorsOf(text)).toEqual([
      { line: at(text, '- files: src/a.ts'), reason: 'files applies only to a write step (mode: write)' },
      { line: files, reason: 'files must be relative paths inside the project: "/etc/passwd"' },
      { line: files, reason: 'files must be relative paths inside the project: "../secret"' },
      { line: at(text, 'colour'), reason: expect.stringContaining('unknown field "colour"') },
    ]);
  });

  it('refuses a duplicate step id, an empty instruction, an unknown check, and a file with no steps', () => {
    const dup = `${HEAD}
## same
Do one.

## same
Do two.
`;
    expect(errorsOf(dup)).toEqual([{ line: at(dup, '## same', 2), reason: 'step id "same" is used more than once' }]);
    const empty = `${HEAD}
## empty
- needs: none
`;
    expect(errorsOf(empty)).toEqual([{ line: at(empty, '## empty'), reason: 'step "empty" has no instruction under its fields' }]);
    const odd = `${HEAD}
## odd
- check: vibes
Do it.
`;
    expect(errorsOf(odd)).toEqual([{ line: at(odd, '- check: vibes'), reason: 'check must be text, list, or review: <what to check>' }]);
    expect(errorsOf(HEAD)).toEqual([{ line: 1, reason: 'the workflow has no steps (add a ## step heading)' }]);
  });

  it('refuses a file with no front matter or no description', () => {
    expect(errorsOf('## a\nDo it.\n')).toEqual([expect.objectContaining({ line: 1 })]);
    expect(errorsOf('---\nname: x-y\n---\n## a\nDo it.\n')).toEqual([{ line: 1, reason: 'front matter needs a description' }]);
  });

  it('refuses an unknown placeholder, and a bad step id', () => {
    const text = `${HEAD}
## Bad_ID
Say {{mystery}}.
`;
    expect(errorsOf(text)).toEqual([
      { line: at(text, '## Bad_ID'), reason: 'step id "Bad_ID" must be lowercase letters, digits and hyphens, starting with a letter' },
      { line: at(text, 'Say {{mystery'), reason: 'unknown placeholder {{mystery}}' },
    ]);
  });
});

describe('command checks', () => {
  const head = `---
name: cmd
description: Command checks
---
`;

  it('reads check: command: as a command check on the step', () => {
    const parsed = parseWorkflow(`${head}\n## write\n- mode: write\n- check: command: npm test\nAdd the feature.\n`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.workflow.steps[0]!.check).toEqual({ kind: 'command', commands: ['npm test'] });
  });

  it('reads a workflow-level check from the front matter', () => {
    const parsed = parseWorkflow(`---\nname: cmd\ndescription: Command checks\ncheck: command: npm test\n---\n\n## write\n- mode: write\nAdd the feature.\n`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.workflow.finalChecks).toEqual(['npm test']);
  });

  it('keeps several check: command: lines, in order', () => {
    const parsed = parseWorkflow(`${head}\n## write\n- mode: write\n- check: command: npm run build\n- check: command: npm test\nAdd the feature.\n`);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.workflow.steps[0]!.check).toEqual({ kind: 'command', commands: ['npm run build', 'npm test'] });
  });

  it('refuses a check: command: line with no command', () => {
    const parsed = parseWorkflow(`${head}\n## write\n- check: command: npm test\n- check: command:\nAdd the feature.\n`);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.map((error) => error.reason)).toContain('check: command: needs a command after it');
  });

  it('refuses an empty command', () => {
    const parsed = parseWorkflow(`${head}\n## write\n- check: command:\nAdd the feature.\n`);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.map((error) => error.reason)).toContain('check must be text, list, or review: <what to check>');
  });
});
