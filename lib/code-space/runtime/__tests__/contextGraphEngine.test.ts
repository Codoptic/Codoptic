import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ContextGraphEngine, isCodopticCheckout } from '../contextGraphEngine';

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

  it('boosts data and retrieval surfaces when the prompt names MongoDB or RAG capabilities', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'context-graph-rag-'));
    try {
      await mkdir(path.join(root, 'api'), { recursive: true });
      await writeFile(path.join(root, 'api/database.py'), 'def initialize_mongodb():\n    return None\n');
      await writeFile(path.join(root, 'api/chatbot.py'), 'class RAGMedicalChatbot:\n    pass\n');
      await writeFile(path.join(root, 'api/routes.py'), 'from .chatbot import RAGMedicalChatbot\n');
      await writeFile(path.join(root, 'README.md'), '# medbot\n');

      const context = await new ContextGraphEngine().collectProjectContext(
        root,
        'Completely disable MongoDB connection and RAG for clinical passage retrieval.',
        { mode: 'code' },
      );

      expect(context.selectedFiles).toEqual(expect.arrayContaining(['api/database.py', 'api/chatbot.py']));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  // Parity build, symbol index: Codoptic's own folder layout is a hint inside Codoptic's checkout and nowhere else.
  describe('Codoptic path hints', () => {
    const layout = {
      'lib/code-space/runtime/toolRegistry.ts': 'export const registry = 1;\n',
      'lib/code-space/runtime/agentRuntime.ts': 'export const a = 1;\n',
      'lib/code-space/runtime/contextGraphEngine.ts': 'export const c = 1;\n',
      'components/code-space/CodeSpaceWorkspace.tsx': 'export const W = 1;\n',
      'src/other.ts': 'export const o = 1;\n',
      'README.md': '# project\n',
    };
    const PROMPT = 'The agent tool harness misbehaves in the Code Space workspace sidebar editor.';

    async function collect(files: Record<string, string>) {
      const root = await mkdtemp(path.join(tmpdir(), 'context-graph-hints-'));
      try {
        for (const [rel, content] of Object.entries(files)) {
          await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
          await writeFile(path.join(root, rel), content);
        }
        return await new ContextGraphEngine().collectProjectContext(root, PROMPT, { mode: 'code' });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }

    it('recognises Codoptic\'s checkout by files only it has', () => {
      expect(isCodopticCheckout(new Set(Object.keys(layout)))).toBe(true);
      expect(isCodopticCheckout(new Set(['lib/code-space/runtime/toolRegistry.ts', 'src/other.ts']))).toBe(false);
    });

    it('boosts the agent harness files in Codoptic\'s own checkout', async () => {
      const context = await collect(layout);
      const target = context.files.find((file) => file.path === 'lib/code-space/runtime/agentRuntime.ts');
      expect(target?.reasons).toContain('route_runtime_surface');
    });

    it('does not boost files in another project that happen to share those folder names', async () => {
      const { 'lib/code-space/runtime/agentRuntime.ts': _a, 'lib/code-space/runtime/contextGraphEngine.ts': _c, ...other } = layout;
      void _a;
      void _c;
      const context = await collect(other);
      for (const file of context.files) {
        expect(file.reasons, file.path).not.toContain('route_runtime_surface');
        expect(file.reasons, file.path).not.toContain('ui_surface');
      }
    });
  });
});
