import { describe, expect, it } from 'vitest';
import { takeLabel, takeOrigin } from './takeLabel';
import { kindLabel } from './referenceKind';

describe('take labels in the person\'s words', () => {
  it('says a picture made on this Mac in words, not the model id', () => {
    const label = takeLabel({ at: Date.UTC(2026, 11, 31, 2, 33), by: 'local:local/z-image-turbo' });
    expect(label).toMatch(/^Take made on this Mac at /);
    expect(label).not.toContain('z-image');
    expect(label).not.toContain('local:');
  });

  it('says an upload and a picture made for the film in plain words', () => {
    expect(takeOrigin('upload')).toBe('uploaded');
    expect(takeOrigin('some-service/model-x')).toBe('made for this film');
  });
});

describe('reference kinds', () => {
  it('does not call a cat or a boat a person', () => {
    expect(kindLabel('person')).toBe('person or character');
    expect(kindLabel('product')).toBe('product');
  });
});

describe('clip labels', () => {
  it('calls a clip a clip, not a take, and says where it was made', () => {
    expect(takeLabel({ at: Date.UTC(2026, 11, 31, 2, 33), by: 'local:fastwan2.2-ti2v-5b', kind: 'clip' })).toMatch(/^Clip made on this Mac at /);
  });
});
