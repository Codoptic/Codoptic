import { NextResponse } from 'next/server';
import { guardPath } from '@/lib/security/pathGuard';
import { serverStatuses } from '@/lib/code-space/runtime/mcp/serverStatus';
import { readPlugins } from '@/lib/code-space/runtime/mcp/plugins';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

/**
 * What each configured tool server offers this project right now. Approved, turned-on servers are started the way a run starts
 * them, so the answer is what the agent would get. Secrets and token values are never in the response.
 */
export async function GET(req: Request): Promise<Response> {
  const rootPath = new URL(req.url).searchParams.get('rootPath') ?? '';
  const guarded = guardPath(rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const status = await serverStatuses(guarded.resolved);
    // Plugins are read with the list, and their approval is set through the approval-protected plugins route.
    const plugins = (await readPlugins(guarded.resolved)).map((item) => item.report);
    return NextResponse.json({ ...status, plugins });
  } catch (error) {
    return publicErrorResponse(error);
  }
}
