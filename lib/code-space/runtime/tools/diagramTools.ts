import { promises as fs } from 'node:fs';
import type { ToolCall } from '@/lib/agent/providers';
import { checkDiagramDsl, formatDiagramCheck, type DiagramCheck } from '@/lib/dsl/check';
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
  const sound = check.ok && sourceIssues.length === 0;
  const unread = sound && ctx.readableDiagram ? readabilityIssues(check, ctx.readableDiagram) : [];
  const ok = sound && unread.length === 0;
  // One that is right but too large is kept as well: at the time limit it is better than nothing.
  if (sound) ctx.lastDiagram = { dsl, stats: check.stats };
  const sourceText = sourceIssues.length
    ? `\nSource problems:\n${sourceIssues.map((issue) => `- line ${issue.line}: ${issue.message}`).join('\n')}`
    : '';
  return {
    content: `${ok || !sound ? '' : 'NOT DONE: every name and link is right, but a person could not read it yet.\n'}${formatDiagramCheck(check)}${unread.map((issue) => `\nerror: ${issue}`).join('')}${sourceText}${ok ? '\nThe diagram is valid and kept as this run\'s result.' : '\nFix every error and call compile_diagram again.'}`,
    isError: !ok,
    recoverable: true,
  };
}

/** What keeps a correct diagram from being read: too many boxes, boxes that touch nothing, two boxes for one place in the code. */
export function readabilityIssues(check: DiagramCheck, limits: { maxNodes: number; maxEdges: number }): string[] {
  const { nodes, edges } = check.diagram;
  const issues: string[] = [];
  if (nodes.length > limits.maxNodes) issues.push(`${nodes.length} boxes; at most ${limits.maxNodes} can be read at once. Merge the parts of one component into one box, and leave out helpers no reader would ask about.`);
  if (edges.length > limits.maxEdges) issues.push(`${edges.length} links; at most ${limits.maxEdges}. Keep the ones that explain how the system works.`);
  const linked = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
  const groupsLinked = (id: string | null | undefined): boolean => Boolean(id) && (linked.has(id!) || groupsLinked(check.diagram.groups.find((group) => group.id === id)?.parentId));
  const alone = edges.length ? nodes.filter((node) => !linked.has(node.id) && !groupsLinked(node.parentId)) : [];
  if (alone.length) issues.push(`Boxes linked to nothing: ${alone.slice(0, 12).map((node) => node.name).join(', ')}. Link them or leave them out.`);
  // Without a source a box cannot be opened in the code or checked against it later. People and outside services have none, so a few are expected.
  const unsourced = nodes.filter((node) => !node.source);
  if (unsourced.length > nodes.length / 3) issues.push(`Boxes with no source: ${unsourced.slice(0, 12).map((node) => node.name).join(', ')}. Give every box that stands for code here source: "path/to/file.ts:line", the line where it is declared. Leave it off only for people and outside services.`);
  const bySource = new Map<string, string[]>();
  for (const node of nodes) if (node.source) bySource.set(node.source, [...(bySource.get(node.source) ?? []), node.name]);
  for (const [source, names] of bySource) if (names.length > 1) issues.push(`${names.join(' and ')} stand for the same code (${source}). Keep one.`);
  return issues;
}
