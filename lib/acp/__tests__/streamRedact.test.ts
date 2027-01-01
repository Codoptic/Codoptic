// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { redactSecretText } from '@/lib/security/secrets';
import { StreamRedactor } from '../server/streamRedact';

const redact = (value: string) => redactSecretText(value, {} as NodeJS.ProcessEnv);

/** A key that the redaction finds, with a letter run so that no cut is at a natural boundary. */
const KEY = `sk-fr-${'Ab3xQ9zL'.repeat(4)}`;
const BODY = KEY.slice(6);

function streamed(pieces: string[]): string {
  const redactor = new StreamRedactor(redact);
  let out = '';
  for (const piece of pieces) out += redactor.push(piece);
  return out + redactor.flush();
}

describe('redacting a streamed answer', () => {
  it('finds a key cut at every place between two pieces', () => {
    const before = 'x'.repeat(1_500) + ' and the key is ';
    const text = `${before}${KEY} then more words.`;
    for (let cut = 0; cut <= text.length; cut += 1) {
      const out = streamed([text.slice(0, cut), text.slice(cut)]);
      expect(out, `cut at ${cut}`).not.toContain(BODY);
      expect(out, `cut at ${cut}`).toContain('[REDACTED]');
    }
  });

  it('finds keys in seeded mixes of piece sizes, with the key placed at random', () => {
    let seed = 20_270_101;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let run = 0; run < 200; run += 1) {
      const filler = 'word '.repeat(Math.floor(next() * 600));
      const text = `${filler}${KEY} ${'tail '.repeat(Math.floor(next() * 400))}`;
      const pieces: string[] = [];
      let at = 0;
      while (at < text.length) {
        const size = 1 + Math.floor(next() * 90);
        pieces.push(text.slice(at, at + size));
        at += size;
      }
      const out = streamed(pieces);
      expect(out, `run ${run}`).not.toContain(BODY);
    }
  });

  it('sends the same words as scrubbing the whole answer at once, when there is no key', () => {
    const text = 'plain words only. '.repeat(300);
    expect(streamed(text.match(/\S+\s*/g) ?? [])).toBe(redact(text));
  });
});
