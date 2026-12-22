import { describe, expect, it } from 'vitest';
import { isMarkdownPath, markdownHeadings, outlineNote, repeatedHeadings, repeatedHeadingsNote } from '../markdownOutline';

const doc = [
  '# Spec',
  '## 1. Overview',
  '```md',
  '## not a heading inside a fence',
  '```',
  '### Detail',
  '## 2. Backend',
  'text',
  '## 2. Backend',
  '## 3. Data flow ##',
].join('\n');

describe('markdown outline', () => {
  it('reads ATX headings with line numbers, skipping fenced code', () => {
    expect(markdownHeadings(doc).map((h) => `${h.line}:${h.level}:${h.text}`)).toEqual(['1:1:Spec', '2:2:1. Overview', '6:3:Detail', '7:2:2. Backend', '9:2:2. Backend', '10:2:3. Data flow']);
  });

  it('finds headings of the same level and text that occur twice', () => {
    expect(repeatedHeadings(doc)).toEqual([{ heading: '## 2. Backend', lines: [7, 9] }]);
    expect(repeatedHeadings('# A\n## B\n### B\n')).toEqual([]);
    expect(repeatedHeadingsNote('SPEC.md', doc)).toContain('## 2. Backend (lines 7, 9)');
    expect(repeatedHeadingsNote('SPEC.md', '# A\n## B\n')).toBe('');
  });

  it('outlines the top two levels, the last ones when there are many', () => {
    expect(outlineNote(doc)).toBe('Its headings so far:\n1: # Spec\n2: ## 1. Overview\n7: ## 2. Backend\n9: ## 2. Backend\n10: ## 3. Data flow');
    expect(outlineNote('plain text')).toBe('');
    const many = Array.from({ length: 50 }, (_, i) => `## S${i}`).join('\n');
    expect(outlineNote(many, 3)).toBe('Its headings so far (the last 3 of 50):\n48: ## S47\n49: ## S48\n50: ## S49');
  });

  it('applies to markdown files only', () => {
    expect(['SPEC.md', 'docs/a.markdown', 'page.mdx'].every(isMarkdownPath)).toBe(true);
    expect(isMarkdownPath('src/a.ts')).toBe(false);
  });
});
