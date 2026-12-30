import { describe, expect, it } from 'vitest';
import { approvalWords } from '../../../components/tic/labels';

describe('the words on an agreement to email people', () => {
  it('says what it is, and what the yes does, not "share"', () => {
    const words = approvalWords({ tool: 'agree_agent', kind: 'share' });
    expect(words).toEqual({ kind: 'Agree to emails', yes: 'Yes, it may email them' });
  });

  it('leaves the words for any other share as they were', () => {
    expect(approvalWords({ tool: 'drive_share', kind: 'share' })).toEqual({ kind: 'Share', yes: 'Yes, share it' });
  });
});
