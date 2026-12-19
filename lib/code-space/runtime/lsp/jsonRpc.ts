/**
 * Message framing for the Language Server Protocol: `Content-Length: N\r\n\r\n` followed by N bytes of JSON.
 *
 * The reader is fed raw stdout chunks and returns every complete message. It never throws on what a server writes:
 * a body over the size limit is skipped (counted in `oversized`), a body that is not JSON is skipped, and a header
 * block without a length is dropped up to the next header.
 */
export const MAX_LSP_MESSAGE_BYTES = 32 * 1024 * 1024;

export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

export class MessageReader {
  private buffer: Buffer = Buffer.alloc(0);
  /** Bytes of an oversized body still to skip. */
  private skipping = 0;
  oversized = 0;

  constructor(private readonly maxBytes = MAX_LSP_MESSAGE_BYTES) {}

  push(chunk: Buffer): unknown[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    const messages: unknown[] = [];
    for (;;) {
      if (this.skipping > 0) {
        const drop = Math.min(this.skipping, this.buffer.length);
        this.buffer = this.buffer.subarray(drop);
        this.skipping -= drop;
        if (this.skipping > 0) return messages;
      }
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return messages;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        // Not a header we understand: drop it and look for the next one.
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (length > this.maxBytes) {
        this.oversized += 1;
        this.buffer = this.buffer.subarray(bodyStart);
        this.skipping = length;
        continue;
      }
      if (this.buffer.length < bodyStart + length) return messages;
      const body = this.buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
      this.buffer = this.buffer.subarray(bodyStart + length);
      try {
        messages.push(JSON.parse(body));
      } catch {
        // A body that is not JSON is skipped; the next message still reads.
      }
    }
  }
}
