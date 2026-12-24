import { NextResponse } from 'next/server';
import { redactSecretText } from '@/lib/security/secrets';

/**
 * An error whose message is safe to return to the client. Anything else is logged on the server and
 * answered with a generic message, because Node's file errors carry absolute paths (audit API-8).
 */
export class PublicError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'PublicError';
  }
}

const FS_MESSAGES: Record<string, { status: number; message: string }> = {
  ENOENT: { status: 404, message: 'Not found.' },
  EACCES: { status: 403, message: 'Permission denied.' },
  EPERM: { status: 403, message: 'Permission denied.' },
  EISDIR: { status: 400, message: 'That path is a folder.' },
  ENOTDIR: { status: 400, message: 'That path is not a folder.' },
  EEXIST: { status: 409, message: 'Something already exists at that path.' },
  ENOTEMPTY: { status: 409, message: 'The folder is not empty.' },
  ENAMETOOLONG: { status: 400, message: 'The name is too long.' },
  ELOOP: { status: 400, message: 'The path contains a symlink loop.' },
};

/** Map an error to a status and a client-safe message. The detail goes to the server log only. */
export function toPublicError(error: unknown, fallback = 'The file operation failed.'): { status: number; message: string } {
  if (error instanceof PublicError) return { status: error.status, message: error.message };
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === 'string' && FS_MESSAGES[code]) {
    console.error('[code-space] file operation failed:', code, error);
    return FS_MESSAGES[code];
  }
  console.error('[code-space] file operation failed:', error);
  return { status: 500, message: fallback };
}

export function publicErrorResponse(error: unknown, fallback?: string) {
  const { status, message } = toPublicError(error, fallback);
  return NextResponse.json({ error: message }, { status });
}

/**
 * For errors a person needs to read, such as a provider's refusal: the message is kept, without secrets or the
 * server's absolute paths.
 */
export function clientMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecretText(message).replace(/(?<![\w:/.])\/(?:Users|home|private|var|tmp|opt|etc|srv|root)\/[^\s'"),;]*/g, '<path>');
}
