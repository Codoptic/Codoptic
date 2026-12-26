import { describe, expect, it } from 'vitest';
import { DEFAULT_PROJECTS } from '@/components/editor/ExampleLoader';
import { exampleNameFor, openProjectName } from '../TopBar';

describe('openProjectName', () => {
  const saved = [{ id: 'p1', name: 'Payments' }];

  it('shows the name of a saved project that is open', () => {
    expect(openProjectName('p1', saved)).toBe('Payments');
  });

  it('shows the example name after an example opens, so the header does not keep the old name', () => {
    expect(openProjectName('default:saas', saved)).toBe('SaaS');
  });

  it('keeps the typed name when no project is open', () => {
    expect(openProjectName(null, saved)).toBeNull();
  });
});

describe('exampleNameFor', () => {
  it('names an example shown on a first visit, and nothing once its text is changed', () => {
    const first = DEFAULT_PROJECTS[0]!;
    expect(exampleNameFor(first.dsl)).toBe('Codoptic');
    expect(exampleNameFor(`${first.dsl}\nMine`)).toBeNull();
  });
});
