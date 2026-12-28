import { sandboxStatus } from '@/lib/code-space/runtime/sandboxRuntime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whether commands run in the shell sandbox. Reading this does not run a command. */
export async function GET() {
  return Response.json(sandboxStatus());
}
