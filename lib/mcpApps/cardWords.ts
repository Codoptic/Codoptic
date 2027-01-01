/**
 * The words of a tool's result as the app wrote them. A run keeps the result as the model read it: inside a frame, with a notice for
 * the model and the structured data on a line of its own (integrationTools.ts, mcp/output.ts). None of that is for a person or a view.
 */
const FRAME_OPEN = /^<mcp_output\b[^\n]*>\n[^\n]*(?:\n|$)/;
const FRAME_CLOSE = /\n?<\/mcp_output>\s*$/;
const STRUCTURED_LINE = /^Structured result: [[{"].*$/gm;

/** The result without the model's frame. Text that has no frame is returned as it is. A result cut short may have lost its last line. */
export function unframedResult(text: string): string {
  return FRAME_OPEN.test(text) ? text.replace(FRAME_OPEN, '').replace(FRAME_CLOSE, '') : text;
}

/** The result for a person to read: no frame, and no line of raw data. */
export function readableResult(text: string): string {
  const words = unframedResult(text);
  return words === text ? text : words.replace(STRUCTURED_LINE, '').replace(/\n{3,}/g, '\n\n').trim();
}
