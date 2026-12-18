import type { CodeSpaceAgentSession, CodeSpaceTreeNode } from '@/lib/code-space/core';

export interface FilePayload {
  path: string;
  content: string;
  hash: string;
  modifiedAt: number;
}

export interface FolderBrowserEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
}

export interface FolderBrowserResponse {
  root?: string;
  parent?: string;
  resolved?: string;
  entries?: FolderBrowserEntry[];
  directories?: Array<{ name: string; path: string }>;
  error?: string;
}

export type KnowledgeGraphSummary = NonNullable<CodeSpaceAgentSession['knowledgeGraph']>;

export interface TreeResponse {
  entries: CodeSpaceTreeNode[];
}

export interface AgentChangeset {
  filePath: string;
  beforeContent: string;
  afterContent: string;
  deleted?: boolean;
  acceptedAt: number;
}

export interface DiffConfirmationState {
  sessionId: string;
  runId: string;
  files: Array<{ path: string; deleted: boolean; unifiedDiff: string }>;
  unifiedDiff: string;
  isGit: boolean;
  summary: string;
}
