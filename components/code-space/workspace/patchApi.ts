import type { WorkspaceRequest } from './useRequestScope';

export interface PatchApplyFile {
  path: string;
  beforeContent: string;
  afterContent: string;
  deleted?: boolean;
}

/** POST /api/code-space/patches (apply). Throws with the server's message when the apply fails. */
export async function applyPatchRemote(
  request: WorkspaceRequest,
  args: { rootPath: string; projectId: string; runId: string; patchId: string; file: PatchApplyFile },
): Promise<void> {
  const response = await request('/api/code-space/patches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'apply',
      rootPath: args.rootPath,
      projectId: args.projectId,
      runId: args.runId,
      patchId: args.patchId,
      files: [args.file],
    }),
  });
  const data = (await response.json()) as { error?: string };
  if (!response.ok) throw new Error(data.error ?? 'Patch apply failed');
}
