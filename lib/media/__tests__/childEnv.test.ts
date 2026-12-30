/** A child process gets an allow-list of the environment, never the API keys Codoptic holds. */
import { describe, expect, it } from 'vitest';
import { childEnv } from '../childEnv';

describe('the environment a picture or set-up child gets', () => {
  it('keeps only the allow-listed names and the values added', () => {
    const env = childEnv({ HF_HUB_OFFLINE: '1' }, { PATH: '/bin', HOME: '/h', OPENAI_API_KEY: 'sk-test-123', GEMINI_KEY: 'g-test', HF_HOME: '/cache' });
    expect(env).toEqual({ PYTHONUNBUFFERED: '1', PATH: '/bin', HOME: '/h', HF_HOME: '/cache', HF_HUB_OFFLINE: '1' });
    expect(Object.keys(env).join(' ')).not.toMatch(/KEY/);
  });
});
