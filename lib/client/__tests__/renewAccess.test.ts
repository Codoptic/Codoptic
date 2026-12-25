import { expect, it, vi } from 'vitest';
import { withRenewedAccess } from '../renewAccess';

const answer = (status: number) => new Response(null, { status });

it('asks for the new token once when several requests are refused, and sends each again', async () => {
  let renewed = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    if (input === '/') {
      renewed = true;
      return answer(200);
    }
    return answer(renewed ? 200 : 401);
  });
  const send = withRenewedAccess(fetcher as unknown as typeof fetch);
  const replies = await Promise.all([send('/api/a'), send('/api/b', { method: 'POST', body: '{}' })]);
  expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
  expect(fetcher.mock.calls.filter(([url]) => url === '/')).toHaveLength(1);
});

it('gives the refusal back when it cannot renew, and leaves other addresses alone', async () => {
  const fetcher = vi.fn(async () => answer(401));
  const send = withRenewedAccess(fetcher as unknown as typeof fetch);
  expect((await send('/api/a')).status).toBe(401);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect((await send('https://example.com/api/a')).status).toBe(401);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
