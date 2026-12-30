import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import type { Transport, TransportSendOptions } from '@modelcontextprotocol/client';
import type { JSONRPCMessage } from '@modelcontextprotocol/client';
import { McpError } from './errors';

/**
 * Newline-delimited JSON-RPC over a child process's stdio (MCP audit F4, F6, F7, F16). The child runs in its own
 * process group, so closing the transport kills what it started, not only the direct child. Its environment is the
 * SDK's safe default plus the entries the configuration allowed. Every line is capped; a line that is not a JSON-RPC
 * message is dropped, and stderr is kept only as a capped tail.
 */

export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;
const KILL_GRACE_MS = 1000;
const STDIO: StdioOptions = ['pipe', 'pipe', 'pipe'];

export interface StdioLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

export class StdioProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  sessionId?: string;

  private child?: ChildProcess;
  private pending = Buffer.alloc(0);
  private discarding = false;
  private stderrTail = '';
  private exited = false;

  constructor(private readonly launch: StdioLaunch) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get stderr(): string {
    return this.stderrTail;
  }

  get isExited(): boolean {
    return this.exited;
  }

  async start(): Promise<void> {
    if (this.child) throw new McpError('mcp_transport_started', 'the transport is already started');
    const child = spawn(this.launch.command, this.launch.args, {
      cwd: this.launch.cwd,
      env: { ...getDefaultEnvironment(), ...this.launch.env } as NodeJS.ProcessEnv,
      detached: process.platform !== 'win32',
      shell: false,
      windowsHide: true,
      stdio: STDIO,
    });
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => this.receive(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES);
    });
    child.on('error', (error) => {
      this.exited = true;
      this.onerror?.(new McpError('mcp_server_crashed', `the server could not start: ${error.message}`));
      this.onclose?.();
    });
    child.on('exit', () => {
      if (this.exited) return;
      this.exited = true;
      this.onclose?.();
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve());
      child.once('error', (error) => reject(error));
    }).catch((error: Error) => {
      throw new McpError('mcp_server_crashed', `the server could not start: ${error.message}`);
    });
  }

  /**
   * Splits stdout into lines. A line over the limit is dropped as it streams in and reported once; the rest of its
   * bytes are skipped up to its newline, so one oversized line cannot grow memory or produce a second report.
   */
  private receive(chunk: Buffer): void {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline < 0 ? chunk.length : newline;
      const piece = chunk.subarray(start, end);
      if (!this.discarding) {
        if (this.pending.length + piece.length > MAX_MESSAGE_BYTES) {
          this.pending = Buffer.alloc(0);
          this.discarding = true;
          this.onerror?.(new McpError('mcp_message_too_large', 'a message from the server is larger than the limit and was dropped'));
        } else {
          this.pending = Buffer.concat([this.pending, piece]);
        }
      }
      if (newline < 0) return;
      if (!this.discarding) {
        const line = this.pending;
        this.pending = Buffer.alloc(0);
        this.dispatch(line);
      }
      this.discarding = false;
      start = newline + 1;
    }
  }

  private dispatch(line: Buffer): void {
    const text = line.toString('utf8').trim();
    if (!text) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.stderrTail = (this.stderrTail + `${text.slice(0, 200)}\n`).slice(-MAX_STDERR_BYTES);
      return;
    }
    if (!message || typeof message !== 'object' || (message as { jsonrpc?: unknown }).jsonrpc !== '2.0') return;
    this.onmessage?.(message as JSONRPCMessage);
  }

  async send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    const child = this.child;
    if (!child || this.exited || !child.stdin || child.stdin.destroyed) {
      throw new McpError('mcp_server_crashed', 'the server is not running');
    }
    await new Promise<void>((resolve, reject) => {
      child.stdin!.write(`${JSON.stringify(message)}\n`, (error) => (error ? reject(error) : resolve()));
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    // The server may have exited while helpers it started live on in its group, so the group is signalled even then.
    this.signal('SIGTERM');
    await this.waitForGroup(KILL_GRACE_MS);
    if (this.groupAlive()) this.signal('SIGKILL');
    await this.waitForGroup(2000);
    child.stdin?.destroy();
  }

  /** Waits until the server and its group have gone, or the time is up. */
  private async waitForGroup(ms: number): Promise<void> {
    const deadline = Date.now() + ms;
    while ((!this.exited || this.groupAlive()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
  }

  /**
   * Whether any process is still in the server's group. The group id is the server's pid: the kernel does not hand that pid to a
   * new process while the group has members, so a live group here is the server's own.
   */
  private groupAlive(): boolean {
    const pid = this.child?.pid;
    if (!pid) return false;
    if (process.platform === 'win32') return !this.exited;
    try {
      process.kill(-pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  private signal(name: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (!pid) return;
    try {
      if (process.platform === 'win32') this.child?.kill(name);
      else process.kill(-pid, name);
    } catch {
      // The group is already gone.
    }
  }
}
