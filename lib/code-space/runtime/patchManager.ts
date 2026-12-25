import { countChanges, unifiedDiff } from '@/lib/code-space/lineDiff';

export interface PatchProposalFileInput {
  path: string;
  beforeContent: string;
  afterContent: string;
  existedBefore?: boolean;
  deleted?: boolean;
}

export interface PatchProposal {
  id: string;
  runId: string;
  projectId: string;
  status: 'proposed' | 'validated' | 'applied' | 'rejected' | 'failed';
  explanation: string;
  filesChanged: string[];
  files: PatchProposalFileInput[];
  diff: string;
  additions: number;
  deletions: number;
  createdAt: number;
}

export function createPatchProposal({
  id,
  runId,
  projectId,
  explanation,
  files,
  createdAt = Date.now(),
}: {
  id: string;
  runId: string;
  projectId: string;
  explanation: string;
  files: PatchProposalFileInput[];
  createdAt?: number;
}): PatchProposal {
  const fileDiffs = files.map((file) => {
    const diff = unifiedDiff(file.path, file.beforeContent, file.deleted ? '' : file.afterContent);
    return { diff, ...countChanges(diff) };
  });
  return {
    id,
    runId,
    projectId,
    status: 'proposed',
    explanation,
    filesChanged: files.map((file) => file.path),
    files,
    diff: fileDiffs.map((item) => item.diff).join('\n'),
    additions: fileDiffs.reduce((sum, item) => sum + item.additions, 0),
    deletions: fileDiffs.reduce((sum, item) => sum + item.deletions, 0),
    createdAt,
  };
}
