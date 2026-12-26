/**
 * Read a JSON request body with an upper bound (audit API-7). The framework does not cap a route handler's
 * body, so an oversized or endless body would be buffered whole. A declared Content-Length over the limit
 * is refused before reading; otherwise the stream is counted and cancelled at the limit.
 *
 * An empty or malformed body reads as `null`, as `req.json().catch(() => null)` did, so each route keeps
 * its own validation and error message.
 */
export const BODY_LIMITS = {
  /** Agent requests carry the conversation history, so they get the largest allowance. */
  agent: 8 * 1024 * 1024,
  /** A run prompt with up to five pictures (about 2 MiB each after shrinking, base64 adds a third) and the history. */
  agentRun: 24 * 1024 * 1024,
  /** What a phone sends: a message with pictures, or a recording. */
  phoneMedia: 15 * 1024 * 1024,
  /** Files, patches and project saves carry file contents. */
  content: 8 * 1024 * 1024,
  /** Steering text, run control and small metadata. */
  small: 64 * 1024,
  /** An approve or reject answer: a scope or a short reason (audit API-5). */
  decision: 4 * 1024,
  /** A lesson or a skill draft the person edits: up to 8,000 characters of text, which is more than an approve answer. */
  learning: 16 * 1024,
} as const;

export type JsonBodyResult = { ok: true; value: unknown } | { ok: false; response: Response };

/**
 * Read a request body as bytes, refusing it past `maxBytes` before it is buffered whole (audit API-9). Used where
 * the body is not JSON, such as a multipart upload. The caller decides what the bytes mean.
 */
export async function readBodyLimited(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; response: Response }> {
  const tooLarge = () => ({
    ok: false as const,
    response: Response.json({ error: `Request body is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.` }, { status: 413 }),
  });
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return tooLarge();
  if (!req.body) return { ok: true, bytes: Buffer.alloc(0) };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return tooLarge();
    }
    chunks.push(value);
  }
  return { ok: true, bytes: Buffer.concat(chunks) };
}

export async function readJsonBody(req: Request, maxBytes: number): Promise<JsonBodyResult> {
  const tooLarge = () => ({
    ok: false as const,
    response: Response.json({ error: `Request body is larger than ${Math.round(maxBytes / 1024)} KiB.` }, { status: 413 }),
  });
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return tooLarge();
  if (!req.body) return { ok: true, value: null };

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return tooLarge();
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: true, value: null };
  }
}
