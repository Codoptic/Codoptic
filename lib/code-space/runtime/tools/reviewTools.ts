import type { ToolCall, ToolSpec } from '@/lib/agent/providers';
import type { CodeAgentContext, ReviewFinding, ToolExecutionResult } from './context';
import { locateQuote } from './verdictTools';

/** How a code reviewer and the checker of its findings answer: by these calls, never by prose (codeReview.ts). */

const MAX_FINDINGS = 12;

export const REPORT_FINDINGS_SPEC: ToolSpec = {
  name: 'report_findings',
  description:
    'Report the problems this change introduces, once, as the last thing you do. Each needs the file and line it is at, one line of the code there copied exactly into quote, and the concrete input or state that makes it go wrong. Send an empty list when you found none: that is a good answer.',
  inputSchema: {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'The defect in one short sentence.' },
            problem: { type: 'string', description: 'What goes wrong, and with which input or state.' },
            severity: { type: 'string', enum: ['high', 'medium', 'low'] },
            file: { type: 'string' },
            line: { type: 'number' },
            quote: { type: 'string', description: 'One line of the code at that place, copied exactly.' },
            suggestion: { type: 'string' },
          },
          required: ['title', 'problem', 'severity', 'file', 'line', 'quote'],
        },
      },
    },
    required: ['findings'],
  },
};

export const RULE_ON_FINDINGS_SPEC: ToolSpec = {
  name: 'rule_on_findings',
  description: 'Say for each finding you were given, by its number, whether it is real, once, as the last thing you do. real is true only when you followed the code and it goes wrong as described.',
  inputSchema: {
    type: 'object',
    properties: {
      rulings: {
        type: 'array',
        items: {
          type: 'object',
          properties: { finding: { type: 'number' }, real: { type: 'boolean' }, reason: { type: 'string', description: 'The code that shows it, or what makes it impossible.' } },
          required: ['finding', 'real', 'reason'],
        },
      },
    },
    required: ['rulings'],
  },
};

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : []);

/** A finding is taken only when the code it quotes is in the file it names, so none points at code that is not there. */
export async function reportFindings(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  if (!ctx.review) return { content: 'report_findings is only for a code reviewer.', isError: true };
  if (!Array.isArray(call.input.findings)) return { content: 'report_findings needs "findings", a list (empty when you found none).', isError: true, recoverable: true };
  const taken: ReviewFinding[] = [];
  const refused: string[] = [];
  for (const [index, item] of records(call.input.findings).slice(0, MAX_FINDINGS).entries()) {
    const finding = { title: text(item.title, 200), problem: text(item.problem, 1_500), file: text(item.file, 400).replace(/^\.\//, ''), quote: typeof item.quote === 'string' ? item.quote : '' };
    const line = Number(item.line);
    const severity = item.severity === 'high' || item.severity === 'low' ? item.severity : 'medium';
    if (!finding.title || !finding.problem) {
      refused.push(`finding ${index + 1}: title and problem are both needed`);
      continue;
    }
    const at = await locateQuote(ctx.root, { claim: finding.title, file: finding.file, quote: finding.quote, ...(Number.isFinite(line) && line > 0 ? { line: Math.floor(line) } : {}) });
    if (typeof at === 'string') {
      refused.push(`finding ${index + 1}: ${at}`);
      continue;
    }
    const suggestion = text(item.suggestion, 800);
    const evidence = finding.quote.trim().slice(0, 300);
    taken.push({ title: finding.title, problem: finding.problem, severity, file: finding.file, line: at, ...(suggestion ? { suggestion } : {}), ...(evidence ? { evidence } : {}) });
  }
  if (refused.length) {
    return { content: `Not recorded yet: ${refused.join('; ')}. Copy the quote from the file with read_file, then send the whole list again. Leave out a finding whose code you cannot find.`, isError: true, recoverable: true };
  }
  ctx.review.findings = taken;
  return { content: `Recorded ${taken.length} finding${taken.length === 1 ? '' : 's'}.` };
}

export function ruleOnFindings(call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.review) return { content: 'rule_on_findings is only for the checker of a code review.', isError: true };
  const rulings = records(call.input.rulings).flatMap((item) => {
    const finding = Number(item.finding);
    const real = item.real === true || item.real === 'true' ? true : item.real === false || item.real === 'false' ? false : undefined;
    return Number.isInteger(finding) && real !== undefined ? [{ finding, real, reason: text(item.reason, 1_000) }] : [];
  });
  if (!rulings.length) return { content: 'rule_on_findings needs "rulings": one {finding, real, reason} for each finding.', isError: true, recoverable: true };
  ctx.review.rulings = rulings;
  return { content: `Recorded ${rulings.length} ruling${rulings.length === 1 ? '' : 's'}.` };
}
