import { attachmentResponse } from '@/lib/remote/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A picture or file that was sent with a message, for the conversation in Code Space. */
export async function GET(req: Request) {
  return attachmentResponse(new URL(req.url).searchParams.get('id') ?? '');
}
