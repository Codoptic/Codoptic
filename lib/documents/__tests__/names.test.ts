import { describe, expect, it } from 'vitest';
import { safeName } from '../index';

describe('file names keep letters of every script', () => {
  it('keeps Vietnamese, Chinese and Arabic names as written', () => {
    expect(safeName('Kế hoạch vườn')).toBe('Kế hoạch vườn');
    expect(safeName('花园计划')).toBe('花园计划');
    expect(safeName('خطة الحديقة')).toBe('خطة الحديقة');
  });
  it('normalises decomposed accents to one form', () => {
    expect(safeName('cafe\u0301 plan')).toBe('café plan');
  });
  it('drops emoji and punctuation, keeping the words', () => {
    expect(safeName('Garden 🌱 plan: draft!')).toBe('Garden plan draft');
  });
  it('takes no path parts, control characters or leading dots', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('..\\..\\secret')).toBe('secret');
    expect(safeName('a\u0000b\nc')).not.toMatch(/[\u0000-\u001f]/);
    expect(safeName('...hidden')).toBe('hidden');
  });
  it('falls back to Document for a name of only spaces or symbols', () => {
    expect(safeName('   ')).toBe('Document');
    expect(safeName('🌱🌱')).toBe('Document');
  });
  it('cuts by whole characters to a safe byte length', () => {
    const long = '花'.repeat(200);
    const out = safeName(long);
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(120);
    expect(out).not.toContain('\uFFFD');
    expect(Buffer.from(out, 'utf8').toString('utf8')).toBe(out);
  });
});
