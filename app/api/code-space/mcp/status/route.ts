import { NextResponse } from 'next/server';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { serverStatuses } from '@/lib/code-space/runtime/mcp/serverStatus';
import { readPlugins } from '@/lib/code-space/runtime/mcp/plugins';
import { readPluginSource } from '@/lib/code-space/runtime/mcp/gitPlugins';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';
import { defaultTokenStore } from '@/lib/code-space/runtime/mcp/oauth';

export const runtime = 'nodejs';

/**
 * What each configured tool server offers this project. A read (GET) starts nothing. A check (POST) starts the approved, turned-on
 * servers the way a run starts them, so the answer is what the agent would get. Secrets and token values are never in the response.
 */
async function answer(rootPath: string, start: boolean): Promise<Response> {
  const guarded = guardPath(rootPath);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid repository path' }, { status: 400 });
  try {
    const status = await serverStatuses(guarded.resolved, { start });
    // Plugins are read with the list, and their approval is set through the approval-protected plugins route.
    // A plugin added from a git address carries its address, branch and commit, so the screen can offer a check for updates.
    const plugins = await Promise.all(
      (await readPlugins(guarded.resolved)).map(async (item) => {
        const source = await readPluginSource(item.report.name);
        return { ...item.report, ...(source ? { gitSource: { url: source.url, commit: source.commit, ...(source.ref ? { ref: source.ref } : {}), ...(source.source ? { folder: source.source } : {}) } } : {}) };
      }),
    );
    // Where sign-ins are kept, so the screen can say when it is the file rather than the Keychain. No secret is read here.
    return NextResponse.json({ ...status, plugins, tokenStorage: defaultTokenStore().backend() });
  } catch (error) {
    return publicErrorResponse(error);
  }
}

export async function GET(req: Request): Promise<Response> {
  return answer(new URL(req.url).searchParams.get('rootPath') ?? '', false);
}

/** Checks each server now. A write, so it needs the approval nonce like the other routes that change what runs. */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const body = read.value as { rootPath?: unknown } | null;
  return answer(typeof body?.rootPath === 'string' ? body.rootPath : '', true);
}
