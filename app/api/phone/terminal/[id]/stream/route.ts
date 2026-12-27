import { notThePhone, phoneCaller } from '@/lib/remote/gate';
import { parseAfter, phoneTerminalStream } from '@/lib/remote/terminal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteContext {
  // Next 15+ delivers route params as a Promise.
  params: Promise<{ id: string }>;
}

/** Live output of one of this phone's terminals. A reconnect sends Last-Event-ID, or ?after=, to get only what it missed. */
export async function GET(req: Request, context: RouteContext) {
  const caller = phoneCaller(req);
  if (!caller) return notThePhone();
  const { id } = await context.params;
  const query = new URL(req.url).searchParams;
  const after = parseAfter(req.headers.get('last-event-id'), query.get('after'));
  const stream = phoneTerminalStream(caller.phoneId, id, after, req.signal);
  return stream ?? Response.json({ error: { message: 'That terminal is no longer open.' } }, { status: 404 });
}
