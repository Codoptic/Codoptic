import { promises as fs } from 'node:fs';
import nodePath from 'node:path';
import { validateSyntaxLightweight } from '@/lib/code-space/agent/editBlocks';
import type { TerminalCommand } from './terminalPolicy';
import type { CodeAgentContext } from './toolExecutor';
import { ValidationRunner, progressiveOrder, type ValidationRunResult } from './validationRunner';
import type { SubagentRunner, SubagentResult } from './subagentRunner';
import { listRepositoryFiles } from './repoMap';
import { runFolderName } from './runFolderName';

export interface CoherenceFinding {
  path: string;
  kind: 'missing_in_diff' | 'syntax' | 'leftover_reference';
  message: string;
}

export interface DiffCoherenceReport {
  findings: CoherenceFinding[];
  diff: string;
}

/** The edit is in the file. Git says "unchanged" of an edit that was lost, and also of one the agent has committed (26 Dec 2026). */
const holds = (root: string, file: string, content: string): Promise<boolean> => fs.readFile(nodePath.resolve(root, file), 'utf8').then((text) => text === content, () => false);

/**
 * The validation/testing agent. Runs AFTER edits are applied and BEFORE the final verdict:
 * reviews the cumulative git diff for integration coherence, runs validation progressively,
 * and (optionally) spawns a test-writer subagent to generate + run focused scripts.
 */
export class IntegrationVerifier {
  constructor(
    private readonly validation: ValidationRunner = new ValidationRunner(),
    private readonly subagents?: SubagentRunner,
  ) {}

  /** Cross-check the cumulative ledger against the real git diff and re-validate syntax. */
  async reviewDiffCoherence(ctx: CodeAgentContext): Promise<DiffCoherenceReport> {
    const findings: CoherenceFinding[] = [];
    const command: TerminalCommand = { kind: 'explore', command: 'git', args: ['diff'], cwd: ctx.root, reason: 'Integration review of the cumulative diff.', timeoutMs: 30_000 };
    const gitResult = await ctx.terminal.run(command, ctx.root, ctx.signal);
    const diff = gitResult.status === 'failed' ? '' : gitResult.output;

    // The set of paths git itself reports as modified or untracked. `git diff -- <path>` output always
    // mentions <path> when it is non-empty (and is empty for an unchanged file), so testing the output
    // for the path could never fire. null = not a usable git work tree: assert nothing.
    const changed = await this.gitChangedPaths(ctx);

    for (const [path, entry] of ctx.ledger) {
      if (entry.deleted) continue;
      if (path.startsWith('.agent/tests/')) continue;
      const actuallyChanged = entry.afterContent !== entry.beforeContent || !entry.existedBefore;
      if (changed && actuallyChanged && !changed.has(path) && !(await holds(ctx.root, path, entry.afterContent)) && !(await this.isGitIgnored(ctx, path))) {
        findings.push({ path, kind: 'missing_in_diff', message: `Edited file ${path} is not changed on disk: the file there does not hold the edit.` });
      }
      for (const diagnostic of validateSyntaxLightweight(path, entry.afterContent)) {
        findings.push({ path, kind: 'syntax', message: diagnostic.message });
      }
    }

    return { findings, diff };
  }

  private async gitChangedPaths(ctx: CodeAgentContext): Promise<Set<string> | null> {
    const status: TerminalCommand = { kind: 'explore', command: 'git', args: ['status', '--porcelain', '-uall'], cwd: ctx.root, reason: 'List files git sees as changed.', timeoutMs: 30_000 };
    const result = await ctx.terminal.run(status, ctx.root, ctx.signal);
    if (result.status !== 'passed') return null;
    const paths = new Set<string>();
    for (const line of result.output.split('\n')) {
      // Terminal output is trimmed, so the first line loses the leading space of its status column
      // (" M README.md" arrives as "M README.md"); a fixed slice(3) then read "EADME.md" and flagged
      // the file as missing from the diff. Strip the one- or two-letter status instead.
      const entry = line.replace(/^[ MADRCUT?!]{1,2}\s/, '').trim();
      if (!entry || entry === line.trim()) continue;
      // Renames print "old -> new"; both ends count as touched.
      for (const part of entry.split(' -> ')) paths.add(part.replace(/^"|"$/g, ''));
    }
    return paths;
  }

  private async isGitIgnored(ctx: CodeAgentContext, path: string): Promise<boolean> {
    const check: TerminalCommand = { kind: 'explore', command: 'git', args: ['check-ignore', '-q', '--', path], cwd: ctx.root, reason: `Is ${path} git-ignored?`, timeoutMs: 15_000 };
    const result = await ctx.terminal.run(check, ctx.root, ctx.signal);
    return result.status === 'passed'; // exit 0 = ignored
  }

  /** Run validation commands in the progressive strategy order. */
  async progressiveValidate(root: string, runId: string, commands: TerminalCommand[], signal?: AbortSignal): Promise<ValidationRunResult[]> {
    return this.validation.runValidationCommands(root, runId, progressiveOrder(commands), signal);
  }

  /** Spawn a test-writer subagent that writes focused scripts to .agent/tests/{runId}/ and runs them. */
  async generateAndRunTestScripts(ctx: CodeAgentContext, runId: string, task: string): Promise<{ folder: string; scripts: string[]; result?: SubagentResult }> {
    const folder = `.agent/tests/${runFolderName(runId)}`;
    if (!this.subagents) return { folder, scripts: [] };
    const changed = Array.from(ctx.ledger.keys()).slice(0, 12).join(', ') || '(see git diff)';
    let result: SubagentResult | undefined;
    try {
      result = await this.subagents.spawn({
        role: 'test-writer',
        task: [
          `Write focused, runnable test scripts under ${folder}/ that exercise the changes made for this task: ${task}.`,
          `Changed files: ${changed}.`,
          `Create each script with create_files (path under ${folder}/); do not create files with shell commands.`,
          'Prefer one small node:test file. Run it with run_command (command "node", args ["--test", "<path>"]), fix the test if it is wrong, and report any source failures honestly. Do not modify source files. Inline scripts (node -e, heredocs) are blocked: put every check in the test file instead.',
        ].join('\n'),
        readOnly: false,
        maxToolCalls: 16,
        // One small test needs a write, a run and a fix or two. A 36-turn allowance let a weak model
        // spend six minutes rewording a blocked `node -e` command after the real work was done.
        maxTurns: 10,
      });
    } catch {
      result = { role: 'test-writer', summary: 'Test-writer subagent failed; continuing with repository validation.', success: false, toolCalls: 0, advisory: true };
    }
    // The test-writer is an extra check spawned by the runtime. Running out of turns says nothing about
    // the change (repository validation still runs), so it is advisory; failing tests it reports are not.
    // The downgrade keys on the runner's structured stop reason, not on the summary text (audit GM-3).
    if (result && !result.success && result.limitReached) result = { ...result, advisory: true };
    const scripts = (await listRepositoryFiles(ctx.root)).filter((file) => file.startsWith('.agent/tests/'));
    return { folder, scripts, result };
  }
}
