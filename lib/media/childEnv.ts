/**
 * The environment a child process on this Mac gets. Codoptic's own environment holds API keys and tokens, so a child
 * gets only what Python, pip and the Hugging Face cache need, plus the values the caller adds.
 */
const KEEP = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'HF_HOME', 'HF_HUB_CACHE', 'HUGGINGFACE_HUB_CACHE', 'XDG_CACHE_HOME'] as const;

export function childEnv(extra: Record<string, string> = {}, source: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const env: Record<string, string> = { PYTHONUNBUFFERED: '1' };
  for (const key of KEEP) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  // Node's spawn takes a ProcessEnv; the object above holds only the names listed, so the cast adds nothing else.
  return { ...env, ...extra } as NodeJS.ProcessEnv;
}
