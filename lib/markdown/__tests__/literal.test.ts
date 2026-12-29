import { describe, expect, it } from 'vitest';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { keepIntrawordStarsLiteral } from '../literal';

const parse = (source: string) => {
  const tree = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).parse(source);
  keepIntrawordStarsLiteral(tree, source);
  return tree;
};
const words = (source: string) => {
  const out: string[] = [];
  const walk = (node: { value?: string; children?: unknown[] }) => {
    if (node.value !== undefined) out.push(node.value);
    (node.children as { value?: string; children?: unknown[] }[] | undefined)?.forEach(walk);
  };
  walk(parse(source) as never);
  return out.join('');
};

describe('keepIntrawordStarsLiteral', () => {
  it.each([
    ['2*3*4', '2*3*4'],
    ['a*b*c and x**y**z', 'a*b*c and x**y**z'],
  ])('keeps the stars inside a word: %s', (source, text) => {
    expect(words(source)).toBe(text);
  });

  it.each([
    ['*word* here', 'word here'],
    ['a *word* here', 'a word here'],
    ['**bold** text', 'bold text'],
  ])('still styles stars that stand apart: %s', (source, text) => {
    expect(words(source)).toBe(text);
  });
});

describe('scripts written without spaces', () => {
  it.each([
    ['中文**粗体**中文', '中文粗体中文'],
    ['日本語**太字**テキスト', '日本語太字テキスト'],
    ['한국어**굵게**텍스트', '한국어굵게텍스트'],
    ['ภาษาไทย**ตัวหนา**ข้อความ', 'ภาษาไทยตัวหนาข้อความ'],
  ])('still makes bold in %s', (source, text) => {
    expect(words(source)).toBe(text);
  });

  it('still keeps stars between Latin letters in a line of Chinese as typed', () => {
    expect(words('中文a*b*c中文')).toBe('中文a*b*c中文');
  });
});
