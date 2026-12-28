import { sandboxStatus } from '@/lib/code-space/runtime/sandboxRuntime';
import { notThePhone, phoneCaller } from '@/lib/remote/gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whether commands on this Mac run in the shell sandbox. The phone never sees a folder path. */
export async function GET(req: Request) {
  if (!phoneCaller(req)) return notThePhone();
  return Response.json(sandboxStatus());
}
