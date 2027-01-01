/**
 * Client-side view of tool calls waiting for a human decision. Pure and framework-free so the
 * reducer can be unit tested and shared by every Code Space stream handler.
 *
 * What the person approves must be what runs (audit API-H2). So nothing here cuts the text: the full
 * command, every edit's search and replace text, and the directory it runs in are kept. Control,
 * bidirectional-override and zero-width characters are rendered as escapes (`\u202E`) instead of
 * being passed through, because they change how a command reads on screen without changing what runs.
 */
export interface PendingToolApproval {
  /** A server's form question, asked of the person: the server's name, its message and the fields to answer. */
  question?: { server: string; message: string; fields: unknown[] };
  toolCallId: string;
  runId?: string;
  tool: string;
  reason: string;
  /** The full one-line description of what will run, with invisible characters escaped. */
  target: string;
  /** Whole blocks of text the card shows in full: edit contents, the input as JSON, and similar. */
  details: ApprovalDetail[];
  /** Directory the call runs in, when the runtime knows it. */
  cwd?: string;
  /** How many control, bidi or zero-width characters were escaped. The card warns when this is above zero. */
  hiddenCharacters: number;
  requestedAt: number;
  /** When it is declined by itself (goal runs). */
  expiresAt?: number;
  /** Asked every time: the answer covers this one action, and nothing longer is offered. */
  everyTime?: boolean;
  /** The website that "allow for this run" would cover. */
  site?: string;
  /** A macOS permission is missing: the card opens the set-up, and going ahead is the answer. */
  setup?: 'accessibility' | 'screen';
  /** Something for the person to do on the live screen, not a permission. */
  yours?: boolean;
  /** The rule "Always allow" would save, when the server offers it. */
  suggestedRule?: string;
}

export interface ApprovalDetail {
  label: string;
  text: string;
}

export interface ApprovalStructuredEvent {
  type: string;
  runId?: string;
  payload?: unknown;
}

/**
 * Characters that change the look of text without changing its meaning for a shell or a file:
 * C0 and C1 controls (other than tab and newline), the Arabic letter mark, zero-width joiners and spaces,
 * the bidi embeddings and overrides (U+202A–U+202E), the bidi isolates (U+2066–U+2069), word joiners
 * (U+2060–U+2064) and the byte order mark (U+FEFF).
 */
const INVISIBLE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

export function escapeInvisibleCharacters(text: string): { text: string; count: number } {
  let count = 0;
  const escaped = text.replace(INVISIBLE, (char) => {
    count += 1;
    return `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
  });
  return { text: escaped, count };
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function describeTarget(tool: string, input: Record<string, unknown> | undefined): { target: string; details: ApprovalDetail[] } {
  if (!input) return { target: tool, details: [] };
  if (tool === 'trust_workspace') {
    // The trust question names the folder and each instruction file, so the user sees what would be trusted.
    const files = Array.isArray(input.files) ? input.files.filter((file): file is string => typeof file === 'string') : [];
    const target = `Trust the instruction files in ${stringField(input.root) || 'this folder'}`;
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    const previews = Array.isArray(input.previews)
      ? input.previews.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      : null;
    // A question from before the card carried text: the paths alone, as it always showed.
    if (!previews) return { target, details: [{ label: 'instruction files', text: files.join('\n') || '(none)' }] };
    // Approving a file is approving what it says (QA pass 3 X-08): each new or changed file is shown, with how much of it.
    const details: ApprovalDetail[] = previews.map((preview) => {
      const size = typeof preview.size === 'number' ? preview.size : 0;
      const shown = typeof preview.shown === 'number' ? preview.shown : size;
      const cut = shown < size ? ` (first ${shown} of ${size} characters)` : '';
      return { label: `${stringField(preview.status) || 'new'}: ${stringField(preview.path) || 'file'}${cut}`, text: stringField(preview.content) };
    });
    const omitted = strings(input.omitted);
    if (omitted.length) details.push({ label: 'new or changed files, not shown here (too much text for the card); read them in the folder before you trust', text: omitted.join('\n') });
    const unchanged = strings(input.unchanged);
    if (unchanged.length) details.push({ label: 'unchanged since you last trusted this folder (not shown)', text: unchanged.join('\n') });
    return { target, details: details.length ? details : [{ label: 'instruction files', text: files.join('\n') || '(none)' }] };
  }
  if (tool === 'trust_hooks') {
    // Hook trust shows every command the hooks file would run, exactly, so the user approves what runs (audit H-01).
    const commands = Array.isArray(input.commands) ? input.commands.filter((item): item is string => typeof item === 'string') : [];
    return {
      target: `Trust the command hooks in ${stringField(input.root) || 'this folder'}`,
      details: [{ label: 'commands run before each tool call', text: commands.join('\n') || '(none)' }],
    };
  }
  // The fingerprint says nothing to a person: what the server would run is in the card that comes with the question.
  if (tool === 'approve_mcp_server') return { target: `Use the tool server “${stringField(input.server)}” in ${stringField(input.root) || 'this folder'}`, details: [] };
  const command = stringField(input.command);
  const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === 'string') : [];
  if (command) {
    // Arguments that contain a newline or spaces are shown as they were passed, so the separation stays visible.
    const details = args.length > 0 ? [{ label: 'arguments', text: args.map((arg, index) => `${index + 1}: ${arg}`).join('\n') }] : [];
    return { target: [command, ...args].join(' '), details };
  }
  if (typeof input.path === 'string') {
    const details = typeof input.content === 'string' ? [{ label: 'new contents', text: input.content }] : [];
    return { target: input.path, details };
  }
  if (Array.isArray(input.edits)) {
    const edits = input.edits.filter((edit): edit is Record<string, unknown> => Boolean(edit) && typeof edit === 'object');
    const paths = [...new Set(edits.map((edit) => stringField(edit.path)).filter(Boolean))];
    const details = edits.map((edit, index) => ({
      label: `edit ${index + 1} of ${edits.length}: ${stringField(edit.path) || 'no path'}`,
      text: [`search:\n${stringField(edit.search)}`, `replace:\n${stringField(edit.replace)}`].join('\n\n'),
    }));
    return { target: paths.join(', ') || tool, details };
  }
  if (Array.isArray(input.files)) {
    const files = input.files.filter((file): file is Record<string, unknown> => Boolean(file) && typeof file === 'object');
    const details = files.map((file) => ({ label: stringField(file.path) || 'file', text: stringField(file.content) }));
    return { target: files.map((file) => stringField(file.path)).filter(Boolean).join(', ') || tool, details };
  }
  // Codoptic's Gmail send (V5_E point 3): who it goes to, the subject and the whole message, each on its own line, never as one JSON block.
  if (tool === 'mcp__codoptic-google__gmail_send') {
    const to = Array.isArray(input.to) ? input.to.map((address) => stringField(address)).filter(Boolean).join(', ') : '';
    return { target: `To ${to || '(nobody named)'}`, details: [{ label: 'Subject', text: stringField(input.subject) || '(no subject)' }, { label: 'Whole message', text: stringField(input.body) || '(empty)' }] };
  }
  if (typeof input.url === 'string') return { target: input.url, details: [] };
  if (typeof input.prompt === 'string') return { target: input.prompt, details: [] };
  // Anything else: show the whole input, so no argument can sit out of sight.
  return { target: tool, details: [{ label: 'input', text: JSON.stringify(input, null, 2) }] };
}

function visible(text: string): { text: string; count: number } {
  return escapeInvisibleCharacters(text);
}

export function reduceToolApprovals(state: PendingToolApproval[], event: ApprovalStructuredEvent): PendingToolApproval[] {
  const payload = (event.payload ?? {}) as { toolCallId?: string; tool?: string; reason?: string; cwd?: string; input?: Record<string, unknown>; suggestedRule?: string; everyTime?: boolean; site?: string; setup?: string; yours?: string; expiresAt?: number };
  switch (event.type) {
    case 'tool.approval.required': {
      if (!payload.toolCallId) return state; // propose-only notices carry no call to approve
      if (state.some((item) => item.toolCallId === payload.toolCallId)) return state;
      const described = describeTarget(payload.tool ?? 'tool', payload.input);
      const target = visible(described.target);
      const card = stringField((payload as { card?: unknown }).card);
      const details = [...described.details, ...(card ? [{ label: 'What you would allow', text: card }] : [])].map((detail) => {
        const label = visible(detail.label);
        const text = visible(detail.text);
        return { label: label.text, text: text.text, hidden: label.count + text.count };
      });
      const cwd = visible(stringField(payload.cwd));
      const hidden = target.count + cwd.count + details.reduce((sum, detail) => sum + detail.hidden, 0);
      const tool = String(payload.tool ?? '');
      const questionInput = payload.input && typeof payload.input === 'object' ? (payload.input as { message?: unknown; fields?: unknown }) : null;
      const question = tool.startsWith('mcp_question:') && questionInput && Array.isArray(questionInput.fields)
        ? { server: tool.slice('mcp_question:'.length), message: visible(String(questionInput.message ?? '')).text, fields: questionInput.fields }
        : undefined;
      return [
        ...state,
        {
          ...(question ? { question } : {}),
          toolCallId: payload.toolCallId,
          runId: event.runId,
          tool: visible(payload.tool ?? 'tool').text,
          reason: visible(payload.reason ?? 'This action needs your approval.').text,
          target: target.text,
          details: details.map(({ label, text }) => ({ label, text })),
          cwd: cwd.text || undefined,
          hiddenCharacters: hidden,
          requestedAt: Date.now(),
          expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined,
          everyTime: payload.everyTime === true || undefined,
          site: typeof payload.site === 'string' ? visible(payload.site).text : undefined,
          setup: payload.setup === 'accessibility' || payload.setup === 'screen' ? payload.setup : undefined,
          yours: typeof payload.yours === 'string' || undefined,
          suggestedRule: typeof payload.suggestedRule === 'string' ? visible(payload.suggestedRule).text : undefined,
        },
      ];
    }
    case 'tool.approved':
    case 'tool.rejected':
    case 'tool.approval.timeout':
      return payload.toolCallId ? state.filter((item) => item.toolCallId !== payload.toolCallId) : state;
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled':
      return event.runId ? state.filter((item) => item.runId !== event.runId) : [];
    default:
      return state;
  }
}
