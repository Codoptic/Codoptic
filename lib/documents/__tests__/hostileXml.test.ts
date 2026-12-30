import { describe, expect, it } from 'vitest';
import { XmlError, findAll, parseXml, serializeXml, textContent } from '../office/xml';

/** Each hostile shape must be refused with an XmlError within a second, not hang and not overflow the stack. */
function refusedQuickly(text: string, why: RegExp): void {
  const started = Date.now();
  let thrown: unknown;
  try {
    const root = parseXml(text);
    serializeXml(root);
    findAll(root, 'x');
    textContent(root);
  } catch (error) {
    thrown = error;
  }
  const seconds = (Date.now() - started) / 1000;
  expect(thrown).toBeInstanceOf(XmlError);
  expect((thrown as Error).message).toMatch(why);
  expect(seconds).toBeLessThan(1);
}

describe('hostile XML parts are refused quickly', () => {
  it('a part with a million unclosed comments does not take quadratic time', () => {
    refusedQuickly(`<a>${'<!--'.repeat(100_000)}</a>`, /comment/);
  }, 20_000);

  it('a part with many unclosed processing instructions does not take quadratic time', () => {
    refusedQuickly(`<a>${'<?'.repeat(100_000)}</a>`, /processing instruction/);
  }, 20_000);

  it('a part nested a hundred thousand deep is refused before it can overflow the stack', () => {
    refusedQuickly(`${'<a>'.repeat(100_000)}${'</a>'.repeat(100_000)}`, /nested too deep/);
  }, 20_000);

  it('a part over the size limit is refused without being parsed', () => {
    refusedQuickly(`<a>${'x'.repeat(33 * 1024 * 1024)}</a>`, /too large/);
  }, 20_000);

  it('a read that runs past its time budget is stopped', async () => {
    const { withTimeBudget } = await import('../office/budget');
    const big = `<root>${'<i>1</i>'.repeat(200_000)}</root>`;
    const started = Date.now();
    expect(() => withTimeBudget(1, () => parseXml(big))).toThrow(/took too long/);
    expect(Date.now() - started).toBeLessThan(1000);
  }, 20_000);
});
