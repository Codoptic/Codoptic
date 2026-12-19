import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { capOutput } from './output';
import { McpError } from './errors';
import { MAX_DESCRIPTION_BYTES, schemaProblem } from './schemaLimits';
import { StdioProcessTransport } from './stdioTransport';
import type { StdioServerSpec } from './configFile';

/**
 * One running MCP server, speaking the protocol through the official SDK client (MCP audit section 5, F4, F6, F7, F16).
 * Every request is guarded by the server's own timeout. A timed-out or crashed session is killed, never left running.
 * Session states: idle, ready, error (the child is gone or was killed), closed (closed on purpose).
 */

export type SessionState = 'idle' | 'ready' | 'error' | 'closed';

export interface DiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface RejectedTool {
  name: string;
  code: string;
  reason: string;
}

export interface CallOutcome {
  text: string;
  isError: boolean;
  truncated: boolean;
  originalBytes: number;
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const CLIENT_INFO = { name: 'codoptic', version: '1.0.0' };

export class McpSession {
  state: SessionState = 'idle';
  private client?: Client;
  private transport?: StdioProcessTransport;
  private readonly inflight = new Set<(error: McpError) => void>();

  constructor(
    readonly spec: StdioServerSpec,
    private readonly options: { cwd?: string } = {},
  ) {}

  get pid(): number | undefined {
    return this.transport?.pid;
  }

  get stderrTail(): string {
    return this.transport?.stderr ?? '';
  }

  async start(): Promise<void> {
    if (this.state === 'ready') return;
    const transport = new StdioProcessTransport({
      command: this.spec.command,
      args: this.spec.args,
      env: this.spec.env,
      cwd: this.options.cwd ?? process.cwd(),
    });
    this.transport = transport;
    const client = new Client(CLIENT_INFO, { capabilities: {} });
    this.client = client;
    client.onerror = (error) => {
      if (error instanceof McpError && error.code === 'mcp_message_too_large') this.abortInflight(error);
    };
    client.onclose = () => {
      if (this.state === 'ready') this.state = 'error';
      this.abortInflight(new McpError('mcp_server_crashed', 'the server closed its connection'));
    };
    try {
      await this.guard(client.connect(transport), this.spec.timeoutMs, 'mcp_init_timeout');
      this.state = 'ready';
    } catch (error) {
      await this.kill();
      if (error instanceof McpError) throw error;
      if (transport.isExited) throw new McpError('mcp_server_crashed', 'the server exited during startup');
      throw new McpError('mcp_init_failed', `the server did not complete startup: ${messageOf(error)}`);
    }
  }

  async listTools(): Promise<{ tools: DiscoveredTool[]; rejected: RejectedTool[] }> {
    const client = this.requireReady();
    const result = await this.guard(client.listTools(), this.spec.timeoutMs, 'mcp_list_timeout').catch((error) => {
      throw this.asCallError(error);
    });
    const tools: DiscoveredTool[] = [];
    const rejected: RejectedTool[] = [];
    for (const raw of result.tools) {
      const name = typeof raw.name === 'string' ? raw.name : '';
      if (!TOOL_NAME.test(name)) {
        rejected.push({ name: name.slice(0, 40), code: 'mcp_tool_name_invalid', reason: 'the tool name is not plain letters, digits, dot, dash or underscore' });
        continue;
      }
      const description = typeof raw.description === 'string' ? raw.description : '';
      if (Buffer.byteLength(description, 'utf8') > MAX_DESCRIPTION_BYTES) {
        rejected.push({ name, code: 'mcp_tool_description_too_large', reason: `the description is larger than ${MAX_DESCRIPTION_BYTES} bytes` });
        continue;
      }
      const schema = (raw.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>;
      const problem = schemaProblem(schema);
      if (problem) {
        rejected.push({ name, code: 'mcp_tool_schema_invalid', reason: problem });
        continue;
      }
      tools.push({ name, description, inputSchema: schema });
    }
    return { tools, rejected };
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallOutcome> {
    const client = this.requireReady();
    const response = await this.guard(
      client.callTool({ name, arguments: args }),
      this.spec.timeoutMs,
      'mcp_call_timeout',
    ).catch((error) => {
      throw this.asCallError(error);
    });
    const parts = Array.isArray(response.content) ? response.content : [];
    const text = parts
      .map((part) => {
        const block = part as { type?: unknown; text?: unknown };
        return block.type === 'text' && typeof block.text === 'string' ? block.text : `[${String(block.type ?? 'unknown')} content omitted]`;
      })
      .join('\n');
    const capped = capOutput(text);
    return { text: capped.text, isError: response.isError === true, truncated: capped.truncated, originalBytes: capped.originalBytes };
  }

  async close(): Promise<void> {
    if (this.state === 'closed') return;
    this.state = 'closed';
    await this.kill();
  }

  private requireReady(): Client {
    if (this.state !== 'ready' || !this.client) throw new McpError('mcp_server_crashed', 'the server is not running');
    return this.client;
  }

  /** Races a request against its timeout and against transport-level aborts, so no request waits forever. */
  private async guard<T>(work: Promise<T>, ms: number, timeoutCode: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort!: (error: McpError) => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = reject;
    });
    this.inflight.add(abort);
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new McpError(timeoutCode, `the server did not answer within ${ms} ms`));
        void this.kill();
      }, ms);
    });
    try {
      return await Promise.race([work, timedOut, aborted]);
    } finally {
      if (timer) clearTimeout(timer);
      this.inflight.delete(abort);
    }
  }

  private abortInflight(error: McpError): void {
    for (const abort of [...this.inflight]) abort(error);
  }

  private asCallError(error: unknown): McpError {
    if (error instanceof McpError) return error;
    if (this.transport?.isExited) return new McpError('mcp_server_crashed', 'the server exited while a request was open');
    return new McpError('mcp_call_failed', messageOf(error));
  }

  private async kill(): Promise<void> {
    if (this.state !== 'closed') this.state = 'error';
    const transport = this.transport;
    if (transport) await transport.close();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

