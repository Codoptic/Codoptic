import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { guardPath } from '@/lib/security/pathGuard';
import { readPlugins, setPluginOption } from '@/lib/code-space/runtime/mcp/plugins';
import { defaultTokenStore } from '@/lib/code-space/runtime/mcp/oauth';
import { McpError } from '@/lib/code-space/runtime/mcp/errors';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

/**
 * Saves the values a plugin asked for (its userConfig). Only keys the plugin declares are accepted, and values are stored in the
 * secret store. Nothing is returned, and nothing is logged: a value is never echoed back.
 */
const Body = z.object({
  projectRoot: z.string().min(1).max(4096),
  plugin: z.string().min(1).max(64),
  values: z.record(z.string().min(1).max(32), z.string().max(4096)).refine((v) => Object.keys(v).length <= 16, 'too many values'),
});

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  const guarded = guardPath(body.data.projectRoot);
  if (!guarded.ok) return NextResponse.json({ error: guarded.reason ?? 'Invalid project path' }, { status: 400 });
  try {
    const plugin = (await readPlugins(guarded.resolved)).find((item) => item.report.name === body.data.plugin);
    if (!plugin) return NextResponse.json({ error: 'No plugin with that name is listed for this project.' }, { status: 404 });
    const declared = new Set(plugin.report.userConfig.map((field) => field.key));
    const store = defaultTokenStore();
    for (const [key, value] of Object.entries(body.data.values)) {
      if (!declared.has(key) || value === '') continue;
      await setPluginOption(store, body.data.plugin, key, value);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof McpError) return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    return publicErrorResponse(error);
  }
}
