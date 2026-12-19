import { redactSecretText } from '@/lib/security/secrets';

/**
 * What a tool call returns to the model: no terminal colour codes, secrets redacted, and at most a fixed number of
 * bytes, keeping the head and the tail (MCP audit F5, F17). The original size is reported so the cut is never silent.
 */
export const MAX_OUTPUT_BYTES = 64 * 1024;

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

export function capOutput(text: string, maxBytes = MAX_OUTPUT_BYTES): { text: string; truncated: boolean; originalBytes: number } {
  const clean = redactSecretText(stripAnsi(text));
  const bytes = Buffer.from(clean, 'utf8');
  if (bytes.length <= maxBytes) return { text: clean, truncated: false, originalBytes: bytes.length };
  const half = Math.floor(maxBytes / 2);
  const head = bytes.subarray(0, half).toString('utf8');
  const tail = bytes.subarray(bytes.length - half).toString('utf8');
  const omitted = bytes.length - 2 * half;
  return {
    text: `${head}\n…[${omitted} bytes omitted; ${bytes.length} bytes in total]…\n${tail}`,
    truncated: true,
    originalBytes: bytes.length,
  };
}
