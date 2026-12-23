import { promises as fs } from 'node:fs';
import type { ToolCall } from '@/lib/agent/providers';
import { checkDiagramDsl, formatDiagramCheck } from '@/lib/dsl/check';
import { checkDiagramSources } from '@/lib/diagram-drift/sourceCheck';
import { resolveWorkspacePath } from '../repoMap';
import type { CodeAgentContext } from './context';
import type { ToolExecutionResult } from '../toolExecutor';

/** Largest diagram source the tool checks. */
const MAX_DSL_CHARS = 200_000;

/**
 * Compile a Codoptic diagram and report every problem that would change what is drawn: syntax errors, edges to
 * undeclared names, duplicate names, empty or overdense graphs, plus readability warnings. Read-only. The last source
 * that passes is kept on the run, so a diagram run can hand it back without the model pasting it again.
 */
export async function compileDiagram(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  let dsl = typeof call.input.dsl === 'string' ? call.input.dsl : '';
  const file = typeof call.input.path === 'string' ? call.input.path.trim() : '';
  if (!dsl && file) {
    const abs = await resolveWorkspacePath(ctx.root, file);
    if (!abs) return { content: `compile_diagram: ${file} is not a file in this project.`, isError: true, recoverable: true };
    try {
      dsl = await fs.readFile(abs, 'utf8');
    } catch (error) {
      return { content: `compile_diagram: cannot read ${file} (${(error as Error).message}).`, isError: true, recoverable: true };
    }
  }
  if (!dsl.trim()) return { content: 'compile_diagram needs "dsl" (diagram source) or "path" (a file holding it).', isError: true, recoverable: true };
  if (dsl.length > MAX_DSL_CHARS) return { content: `compile_diagram: the source is ${dsl.length} characters; the limit is ${MAX_DSL_CHARS}. Split it into layers.`, isError: true, recoverable: true };
  const check = checkDiagramDsl(dsl);
  // A node's source must name a file in this repository (and a line inside it): a path the model made up is an error.
  const sourceIssues = await checkDiagramSources(dsl, ctx.root);
  const ok = check.ok && sourceIssues.length === 0;
  if (ok) ctx.lastDiagram = { dsl, stats: check.stats };
  const sourceText = sourceIssues.length
    ? `\nSource problems:\n${sourceIssues.map((issue) => `- line ${issue.line}: ${issue.message}`).join('\n')}`
    : '';
  return {
    content: `${formatDiagramCheck(check)}${sourceText}${ok ? '\nThe diagram is valid and kept as this run\'s result.' : '\nFix every error and call compile_diagram again.'}`,
    isError: !ok,
    recoverable: true,
  };
}
