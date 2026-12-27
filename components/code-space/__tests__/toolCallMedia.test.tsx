import { describe, expect, it } from 'vitest';
import { describeToolCall } from '../agentTimeline';

// A tool server's picture and link reach the person on the tool line. Only pictures of a type a browser shows, and only http and https links, are kept.
const call = (media?: unknown) =>
  ({ id: 't1', name: 'mcp__charts__render', status: 'success', summary: '', createdAt: 1, updatedAt: 1, media }) as never;

describe('tool line media', () => {
  it('keeps a picture the tool returned so the line can show it small', () => {
    const line = describeToolCall(call({ pictures: [{ mediaType: 'image/png', data: 'AAAA' }], links: [] }));
    expect(line.pictures).toEqual([{ mediaType: 'image/png', data: 'AAAA' }]);
  });

  it('drops a picture of a type a browser does not show, or data that is not base64', () => {
    const line = describeToolCall(call({ pictures: [{ mediaType: 'text/html', data: 'AAAA' }, { mediaType: 'image/png', data: '<script>' }], links: [] }));
    expect(line.pictures ?? []).toEqual([]);
  });

  it('keeps only http and https links, each with its name', () => {
    const line = describeToolCall(
      call({
        pictures: [],
        links: [
          { uri: 'https://example.test/doc', name: 'Doc' },
          { uri: 'javascript:alert(1)', name: 'Bad' },
          { uri: 'file:///etc/passwd', name: 'Local' },
        ],
      }),
    );
    expect(line.links).toEqual([{ uri: 'https://example.test/doc', name: 'Doc' }]);
  });

  it('has no media when the call returned none', () => {
    const line = describeToolCall(call());
    expect(line.pictures ?? []).toEqual([]);
    expect(line.links ?? []).toEqual([]);
  });
});
