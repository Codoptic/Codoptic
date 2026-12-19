/** An MCP failure with a stable code. The code, never the message, is what the gate and the model act on. */
export class McpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpError';
    this.code = code;
  }
}
