import { describe, expect, it } from 'vitest';
import { requestText } from '../requestText';

describe('what a person reads before allowing a call', () => {
  it('is the command as it will run when there is nothing else', () => {
    expect(requestText({ command: 'npm test' })).toBe('npm test');
  });

  it('names everything else the command carries, and hides secrets in both', () => {
    const text = requestText({ command: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz123456" https://x.test', description: 'Fetch it', timeoutMs: 5, env: { API_KEY: 'sk-abcdefghijklmnopqrstuvwxyz654321' } });
    expect(text.split('\n')[0]).toContain('https://x.test');
    expect(text).toContain('description: Fetch it');
    expect(text).toContain('timeoutMs: 5');
    expect(text).not.toContain('sk-abcdef');
  });

  it('shows the values of a call that is not a command', () => {
    expect(JSON.parse(requestText({ path: 'a.ts', recursive: true }))).toEqual({ path: 'a.ts', recursive: true });
  });
});
