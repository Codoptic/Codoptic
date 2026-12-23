/**
 * Checks the `source` of every node in a diagram source against the repository: the file must exist inside the project
 * (not through a symbolic link out of it), and a line must be within the file. Used by compile_diagram so the diagram
 * agent fixes a path it made up before the diagram is kept. Reads no file content beyond its line count.
 */
import { promises as fs } from 'node:fs';
import { parse } from '@/lib/dsl/parser';
import { type Statement } from '@/lib/dsl/ast';
import { parseSourceRef } from '@/lib/dsl/sourceRef';
import { MAX_TEXT_FILE_BYTES, isPathInside, isSecretFilePath, normalizeContextPath, resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';

export interface SourceIssue {
  line: number;
  message: string;
}

interface SourcedNode {
  name: string;
  value: string;
  line: number;
}

function collect(statements: Statement[], out: SourcedNode[]): void {
  for (const statement of statements) {
    if (statement.type === 'group') collect(statement.body, out);
    if (statement.type !== 'node' && statement.type !== 'group') continue;
    const entry = statement.props?.entries.filter((e) => e.key === 'source').at(-1);
    if (entry && statement.type === 'node') out.push({ name: statement.name, value: String(entry.value), line: entry.span.line });
  }
}

export async function checkDiagramSources(dsl: string, root: string): Promise<SourceIssue[]> {
  const { program } = parse(dsl);
  const nodes: SourcedNode[] = [];
  collect(program.statements, nodes);
  const issues: SourceIssue[] = [];
  for (const node of nodes) {
    const ref = parseSourceRef(node.value);
    const label = `Node "${node.name}" has source "${node.value}"`;
    const relative = normalizeContextPath(ref.path);
    if (!ref.path || relative.split('/').includes('..') || !isPathInside(root, relative)) {
      issues.push({ line: node.line, message: `${label}: the path must be relative to the repository and stay inside it.` });
      continue;
    }
    if (isSecretFilePath(relative)) {
      issues.push({ line: node.line, message: `${label}: that is a secret or credential file. Point the node at the code that uses it instead.` });
      continue;
    }
    const real = await resolveWorkspacePath(root, relative);
    if (!real) {
      issues.push({ line: node.line, message: `${label}: ${ref.path} is not a file in this repository. Use a path from repo_map or list_files.` });
      continue;
    }
    if (ref.line === null) continue;
    try {
      const stat = await fs.stat(real);
      if (!stat.isFile()) {
        issues.push({ line: node.line, message: `${label}: ${ref.path} is not a file.` });
      } else if (stat.size <= MAX_TEXT_FILE_BYTES) {
        const lines = (await fs.readFile(real, 'utf8')).split(/\r?\n/).length;
        if (ref.line > lines) issues.push({ line: node.line, message: `${label}: ${ref.path} has ${lines} lines, so line ${ref.line} does not exist.` });
      }
    } catch {
      issues.push({ line: node.line, message: `${label}: ${ref.path} cannot be read.` });
    }
  }
  return issues;
}
