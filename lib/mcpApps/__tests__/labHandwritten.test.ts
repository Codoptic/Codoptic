import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The hand-written lab server (scripts/mcp-apps-lab) is a real stdio server. These tests talk to it the way the host does.
const server = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/mcp-apps-lab/handwrittenServer.mjs');

async function ask(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    const answer = new Promise<Record<string, any>>((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 5000);
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const message = JSON.parse(line);
          if (message.id === 2) {
            clearTimeout(timer);
            resolve(message);
          }
        }
      });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method, params })}\n`);
    return await answer;
  } finally {
    child.kill();
  }
}

describe('hand-written lab server (scripts/mcp-apps-lab/handwrittenServer.mjs)', () => {
  it('offers a form card that the model can show', async () => {
    const reply = await ask('tools/list');
    const tools: Array<Record<string, any>> = reply.result.tools;
    const form = tools.find((tool) => tool.name === 'ask_form');
    expect(form).toBeDefined();
    expect(form?._meta?.ui?.resourceUri).toBe('ui://codoptic-lab/form');
    expect(form?._meta?.ui?.visibility).toEqual(['model', 'app']);
  });

  it('has an app-only answer tool that changes data, so the host asks the person first', async () => {
    const reply = await ask('tools/list');
    const tools: Array<Record<string, any>> = reply.result.tools;
    const answer = tools.find((tool) => tool.name === 'record_answer');
    expect(answer).toBeDefined();
    expect(answer?._meta?.ui?.visibility).toEqual(['app']);
    expect(answer?.annotations?.readOnlyHint).not.toBe(true);
  });

  it('the form card follows the theme the host sends, in its start answer and in a change', async () => {
    const reply = await ask('resources/read', { uri: 'ui://codoptic-lab/form' });
    const html: string = reply.result.contents[0].text;
    expect(html).toContain('ui/notifications/host-context-changed');
    expect(html).toContain('hostContext');
    expect(html).toContain('data-theme');
    expect(html).toContain('id="name"');
    expect(html).toContain('id="note"');
  });
});
