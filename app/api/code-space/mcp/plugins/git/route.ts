import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { MCP_SERVER_NAME_PATTERN } from '@/lib/code-space/runtime/mcpApproval';
import { McpError } from '@/lib/code-space/runtime/mcp/errors';
import {
  applyUpdate,
  checkUpdate,
  fetchPinned,
  installStaged,
  listMarketplace,
  previewCommit,
  readPluginSource,
  resolveRef,
  takeSubfolder,
} from '@/lib/code-space/runtime/mcp/gitPlugins';
import { publicErrorResponse } from '@/lib/code-space/runtime/publicErrors';

export const runtime = 'nodejs';

/**
 * Plugins from a git address. The person gives an address and an optional branch or tag; the server resolves it to one commit,
 * previews what it contains (with warnings for hooks and servers), and installs that exact commit on their OK. Nothing from the
 * fetched folder runs here. Installed plugins can be checked for an update, which shows the difference before it is applied.
 */
const Commit = z.string().regex(/^[0-9a-f]{40}$/);
const Url = z.string().min(8).max(2048);
const Ref = z.string().min(1).max(120).optional();
const Source = z.string().min(3).max(200).optional();
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview'), url: Url, ref: Ref }),
  z.object({ action: z.literal('add'), url: Url, commit: Commit, ref: Ref }),
  z.object({ action: z.literal('marketplace'), url: Url, ref: Ref }),
  z.object({ action: z.literal('marketplace-add'), url: Url, commit: Commit, ref: Ref, source: z.string().min(3).max(200) }),
  z.object({ action: z.literal('check'), plugin: z.string().regex(MCP_SERVER_NAME_PATTERN) }),
  z.object({ action: z.literal('apply'), plugin: z.string().regex(MCP_SERVER_NAME_PATTERN), commit: Commit }),
]);

const pluginsDir = () => path.join(os.homedir(), '.codoptic', 'plugins');
const parentDir = () => path.join(os.homedir(), '.codoptic', 'plugin-staging');
const sourcesDir = () => path.join(os.homedir(), '.codoptic', 'plugin-sources');

export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const body = Body.safeParse(read.value ?? {});
  if (!body.success) return NextResponse.json({ error: 'Give an https address, and a branch or tag if you want one.' }, { status: 400 });
  const data = body.data;
  try {
    if (data.action === 'preview') {
      const commit = await resolveRef(data.url, data.ref);
      return NextResponse.json({ ok: true, commit, preview: await previewCommit(data.url, commit, parentDir()) });
    }
    if (data.action === 'add') {
      const staged = await fetchPinned(data.url, data.commit, parentDir());
      const name = await installStaged(staged, pluginsDir(), { url: data.url, commit: data.commit, ...(data.ref ? { ref: data.ref } : {}) }, sourcesDir());
      return NextResponse.json({ ok: true, name });
    }
    if (data.action === 'marketplace') {
      const commit = await resolveRef(data.url, data.ref);
      return NextResponse.json({ ok: true, commit, plugins: await listMarketplace(data.url, commit, parentDir()) });
    }
    if (data.action === 'marketplace-add') {
      const staged = await takeSubfolder(data.url, data.commit, data.source, parentDir());
      const name = await installStaged(staged, pluginsDir(), { url: data.url, commit: data.commit, source: data.source, ...(data.ref ? { ref: data.ref } : {}) }, sourcesDir());
      return NextResponse.json({ ok: true, name });
    }
    const source = await readPluginSource(data.plugin, sourcesDir());
    if (!source) throw new McpError('mcp_plugin_source', 'this plugin was not added from a git address, so it has no update to check');
    if (data.action === 'check') {
      const commit = await resolveRef(source.url, source.ref);
      const { staged, diff, warnings } = await checkUpdate(data.plugin, source.url, commit, pluginsDir(), parentDir(), false, source.source);
      await fs.rm(staged, { recursive: true, force: true });
      return NextResponse.json({ ok: true, commit, diff, warnings });
    }
    const { staged } = await checkUpdate(data.plugin, source.url, data.commit, pluginsDir(), parentDir(), false, source.source);
    await applyUpdate(staged, pluginsDir(), data.plugin, { ...source, commit: data.commit }, sourcesDir());
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof McpError) return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    return publicErrorResponse(error);
  }
}
