// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWorkflow } from '../workflowFormat';

// The ready workflows in examples/workflows must stay valid, so a person who copies one is not handed a broken file.
const dir = path.join(process.cwd(), 'examples', 'workflows');

describe('ready workflows', () => {
  it('ships three workflows, each valid and named after its file', () => {
    const files = readdirSync(dir).filter((file) => file.endsWith('.md')).sort();
    expect(files).toEqual(['change-many-files.md', 'research-question.md', 'review-change.md']);
    for (const file of files) {
      const parsed = parseWorkflow(readFileSync(path.join(dir, file), 'utf8'));
      expect({ file, ok: parsed.ok, problems: parsed.ok ? [] : parsed.errors }).toEqual({ file, ok: true, problems: [] });
      if (parsed.ok) expect(parsed.workflow.name).toBe(file.replace(/\.md$/, ''));
    }
  });
});
