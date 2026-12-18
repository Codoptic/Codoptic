'use client';

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { isAbortError } from '@/lib/code-space/client/fetchWithTimeout';
import type { CodeSpaceProject } from '@/lib/code-space/core';
import { saveCodeSpaceProject } from '@/lib/code-space/persistence';
import type { KnowledgeGraphSummary } from './types';
import type { WorkspaceProjectRequest } from './useRequestScope';

/** Git status refresh and the active project's knowledge-graph summary. */
export function useProjectGit(params: {
  activeProject: CodeSpaceProject | null;
  setProjects: Dispatch<SetStateAction<CodeSpaceProject[]>>;
  requestInProject: WorkspaceProjectRequest;
}) {
  const { activeProject, setProjects, requestInProject } = params;
  const [activeProjectKnowledgeGraph, setActiveProjectKnowledgeGraph] = useState<KnowledgeGraphSummary | null>(null);

  const refreshGitStatus = useCallback(
    async (project: CodeSpaceProject) => {
      if (!project.rootPath) return;
      try {
        const res = await requestInProject(project.id, '/api/code-space/git-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootPath: project.rootPath }),
        });
        if (!res.ok) return;
        const git = await res.json();
        const next = { ...project, git, branch: git.branch ?? project.branch, updatedAt: Date.now() };
        setProjects((current) => current.map((item) => (item.id === next.id ? next : item)));
        await saveCodeSpaceProject(next);
      } catch {
        // Git status is opportunistic; non-git folders still work as editable projects.
      }
    },
    [requestInProject, setProjects],
  );

  useEffect(() => {
    let cancelled = false;
    setActiveProjectKnowledgeGraph(null);
    if (!activeProject?.rootPath) {
      return () => {
        cancelled = true;
      };
    }

    const root = activeProject.rootPath;
    const projectId = activeProject.id;
    void requestInProject(projectId, `/api/code-space/knowledge-graph?root=${encodeURIComponent(root)}`)
      .then(async (res) => {
        if (cancelled || res.status === 404) return;
        const data = (await res.json()) as {
          exists?: boolean;
          metadata?: { nodeCount: number; edgeCount: number; generatedAt: number };
        };
        if (!res.ok || !data.exists || !data.metadata) return;
        setActiveProjectKnowledgeGraph({
          projectId,
          nodeCount: data.metadata.nodeCount,
          edgeCount: data.metadata.edgeCount,
          viewUrl: `/api/code-space/knowledge-graph/view?root=${encodeURIComponent(root)}`,
          reportPath: '.codoptic-cache/knowledge-graph/GRAPH_REPORT.md',
          createdAt: data.metadata.generatedAt,
        });
      })
      .catch((error) => {
        if (!cancelled && !isAbortError(error)) setActiveProjectKnowledgeGraph(null);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProject?.id, activeProject?.rootPath]);

  return { refreshGitStatus, activeProjectKnowledgeGraph, setActiveProjectKnowledgeGraph };
}
