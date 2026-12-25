import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ImplementationContract } from '@/lib/code-space/core';
import { RequirementChecklist } from '../RequirementChecklist';

it('opens a conversation saved before requirements had a state', () => {
  const contract = { requirements: [{ id: 'r1', text: 'Old requirement' }] } as unknown as ImplementationContract;
  expect(renderToStaticMarkup(<RequirementChecklist contract={contract} />)).toBe('');
});
