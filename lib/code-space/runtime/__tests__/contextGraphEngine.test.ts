import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContextGraphEngine } from '../contextGraphEngine';

describe('ContextGraphEngine', () => {
  it('promotes prompt-referenced implementation files into the evidence bundle', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'context-graph-file-ref-'));
    try {
      await mkdir(path.join(root, 'backend/api'), { recursive: true });
      await writeFile(path.join(root, 'backend/api/chatbot.py'), 'class RAGMedicalChatbot:\n    pass\n');
      await writeFile(path.join(root, 'backend/api/routes.py'), 'from .chatbot import RAGMedicalChatbot\n');
      await writeFile(path.join(root, 'README.md'), '# medbot\n');

      const context = await new ContextGraphEngine().collectProjectContext(
        root,
        'Fix backend/api/chatbot.py because the application reports a Python indentation failure there.',
        { mode: 'code' },
      );

      expect(context.selectedFiles).toContain('backend/api/chatbot.py');
      const target = context.files.find((file) => file.path === 'backend/api/chatbot.py');
      expect(target?.reasons).toContain('explicit_file');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('maps container runtime paths back to repository files', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'context-graph-runtime-path-'));
    try {
      await mkdir(path.join(root, 'api'), { recursive: true });
      await writeFile(path.join(root, 'api/database.py'), 'class DatabaseManager:\n    pass\n');
      await writeFile(path.join(root, 'api/app.py'), 'from .database import DatabaseManager\n');
      await writeFile(path.join(root, 'README.md'), '# medbot\n');

      const context = await new ContextGraphEngine().collectProjectContext(
        root,
        'Disable MongoDB and RAG. Runtime failed in File "/app/api/database.py", line 49 during MongoClient initialization.',
        { mode: 'code' },
      );

      expect(context.selectedFiles).toContain('api/database.py');
      const target = context.files.find((file) => file.path === 'api/database.py');
      expect(target?.reasons).toContain('explicit_file');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Topic words in the request ("agent", "code space", "mongo", "chatbot") used to boost hand-picked folders, two of
  // them only inside Codoptic's own checkout. Evidence now comes from what the request points at (paths, @mentions,
  // tabs, attachments), from words shared with file paths, and from the import graph; never from a topic list.
  it('gives no folder a boost for a topic word, in Codoptic\'s layout or anywhere else', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'context-graph-topics-'));
    try {
      const layout: Record<string, string> = {
        'lib/code-space/runtime/toolRegistry.ts': 'export const registry = 1;\n',
        'lib/code-space/runtime/agentRuntime.ts': 'export const a = 1;\n',
        'lib/code-space/runtime/contextGraphEngine.ts': 'export const c = 1;\n',
        'components/code-space/CodeSpaceWorkspace.tsx': 'export const W = 1;\n',
        'api/database.py': 'def initialize_mongodb():\n    return None\n',
        'README.md': '# project\n',
      };
      for (const [rel, content] of Object.entries(layout)) {
        await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
        await writeFile(path.join(root, rel), content);
      }
      const context = await new ContextGraphEngine().collectProjectContext(
        root,
        'The agent tool harness misbehaves in the Code Space workspace sidebar; also disable MongoDB and RAG for the chatbot.',
        { mode: 'code' },
      );
      for (const file of context.files) {
        expect(file.reasons, file.path).not.toContain('route_runtime_surface');
        expect(file.reasons, file.path).not.toContain('ui_surface');
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
