import { describe, expect, it } from 'vitest';
import { checkDiagramDsl } from '../check';

describe('where a warning points', () => {
  it('names the line of the box it is about', () => {
    const { warnings } = checkDiagramDsl('Api Gateway\nApi\nStore [icon: not-an-icon-xyz]\ngroup Rest {\n  src/a.ts\n}\nApi > Store: reads');
    const lineFor = (text: string) => warnings.find((warning) => warning.message.includes(text))?.line;
    expect(lineFor('Nodes with no edge')).toBe(1);
    expect(lineFor('Icons the editor')).toBe(3);
    expect(lineFor('file paths')).toBe(5);
    const later = checkDiagramDsl('Api\nStore\nApi Gateway\nApi > Store: reads').warnings.find((warning) => warning.message.includes('no edge'));
    expect(later?.line).toBe(3);
  });
});
