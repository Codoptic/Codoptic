import { describe, expect, it } from 'vitest';
import { oneReport } from '../report';
import { describeError, parseJsonObject } from '../text';
import { SourceBook } from '../book';

const body = 'Tokyo has 36.9 million people [F6].\n\n## Length\n- 21,196 km [F9]';

describe('oneReport', () => {
  it('leaves a single report alone', () => {
    expect(oneReport(`# Tokyo\n\n${body}`)).toBe(`# Tokyo\n\n${body}`);
    expect(oneReport('Uses C # here.\n\n## Part')).toBe('Uses C # here.\n\n## Part');
  });

  it('keeps the last report when a draft came first, on the same line or its own', () => {
    expect(oneReport(`# Draft\n\n${body} # Final title\n\n${body}`)).toBe(`# Final title\n\n${body}`);
    expect(oneReport(`# Draft\n\n${body}\n\n# Final title\n\n${body}`)).toBe(`# Final title\n\n${body}`);
  });

  it('keeps the whole one when the last was cut off', () => {
    expect(oneReport(`# Draft\n\n${body}\n\n# Fin`)).toBe(`# Draft\n\n${body}`);
  });
});

describe('what a report shows of a page', () => {
  it('names the reason a service gave, not its error body', () => {
    expect(describeError(new Error('422 Unprocessable Entity: {"error":{"message":"The page returned HTTP 404.","type":"x"}}'))).toBe('The page returned HTTP 404.');
    expect(describeError(new Error('The site answered 403.'))).toBe('The site answered 403.');
  });

  it('keeps a title on one line', () => {
    const book = new SourceBook([]);
    expect(book.addLocal({ address: 'a.md', title: 'Great Wall\n   \t- Kids', date: null, text: 'x' }).title).toBe('Great Wall - Kids');
  });
});

describe('parseJsonObject', () => {
  it('takes the first whole object when the answer was sent twice', () => {
    expect(parseJsonObject('{"a":{"b":"}"}}\n[thinking]{"a":{"b":"}"}}')).toEqual({ a: { b: '}' } });
  });

  it('looks past braces in prose and a fence, and refuses one that never closes', () => {
    expect(parseJsonObject('For {id} I found:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonObject('{"a":1')).toBeNull();
    expect(parseJsonObject('nothing')).toBeNull();
  });
});
