import { describe, expect, it } from 'vitest';
import { openProjectName } from '../TopBar';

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
