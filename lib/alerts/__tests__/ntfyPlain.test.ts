import { describe, expect, it } from 'vitest';
import { ntfyMessage, type AlertMessage } from '../message';

const base: AlertMessage = { headline: 'Approve this', project: 'demo', task: 'Clean up', choices: [], urgent: false };

describe('ntfy text', () => {
  it('shows the run words as plain text and keeps the exact command as written', () => {
    const { message } = ntfyMessage({
      ...base,
      body: '**Delete** the `build` folder:\n\n| Path | Size |\n|---|---|\n| build | 4 MB |',
      detail: 'rm -rf *_build_*',
    });
    expect(message).toContain('Delete the build folder');
    expect(message).toContain('Path: build, Size: 4 MB');
    expect(message).not.toContain('**');
    expect(message).not.toContain('|---|');
    expect(message).toContain('rm -rf *_build_*');
  });
});
