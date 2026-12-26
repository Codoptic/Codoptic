import { attachmentResponse } from '@/lib/remote/attachments';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A picture or file that was sent with a message, for the phone's conversation. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return attachmentResponse(new URL(req.url).searchParams.get('id') ?? '');
}
