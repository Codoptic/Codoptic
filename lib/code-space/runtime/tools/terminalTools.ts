import { type ToolCall } from '@/lib/agent/providers';
import { splitAndChain, splitCommandLine, shellOperatorAdvice } from '../commandLine';
import { isRiskyTerminalCommand, type TerminalCommand } from '../terminalPolicy';
import path from 'node:path';
import {
  formatAutonomyBlockedToolMessage,
  isAutonomyPolicyFailureRecoverable,
} from '../autonomyPolicy';
import {
  startBackgroundJob,
  appendJobOutput,
  matchNotifyPattern,
  completeJob,
} from '../backgroundJobs';
import { writeAgentArtifact } from '@/lib/code-space/agent/artifacts';
import { clipHeadTail } from '../outputClip';
import {
  createPtySession,
  writePtySession,
  readPtySession,
  waitForPtySession,
  signalPtySession,
  disposePtySession,
} from '../ptySessionManager';
import { CodeAgentContext, ToolExecutionResult } from './context';
import { MAX_TOOL_OUTPUT, clip, str } from './shared';
import type { ToolHost } from './host';

export function isValidationLikeCommand(command: string, output: string): boolean {
  const combined = `${command}\n${output}`;
  return (
    /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:lint|test|typecheck|build|verify|check|compile|format)(?:\b|:)/i.test(
      command,
    ) ||
    /\b(?:eslint|tsc|vitest|jest|mocha|pytest|ruff|mypy|go\s+test|cargo\s+test|cargo\s+check)\b/i.test(
      command,
    ) ||
    /\b(?:error|warning)\s+['"`]?[^'"`\n]+['"`]?\s+(?:is\s+)?(?:defined|assigned|never|not|missing|unexpected|invalid)/i.test(
      combined,
    ) ||
    /\b(?:prefer-const|no-unused-vars|@typescript-eslint\/|TS\d{4}|SyntaxError|TypeError|AssertionError)\b/i.test(
      combined,
    )
  );
}

export const INLINE_SCRIPT = /^(?:node|python3?|ruby|perl|php|deno|bun)$/i;

/** Say what to do instead of a gated command; "ask the user" sent models into a dozen rewordings of the same one-liner. */
export function gatedCommandMessage(commandName: string, args: string[]): string {
  const shown = `${commandName} ${args.join(' ')}`.slice(0, 200);
  const inline =
    INLINE_SCRIPT.test(commandName) &&
    args.some((arg) => /^(?:-e|-c|--eval|--print|-p)$/.test(arg));
  if (inline) {
    return `Command "${shown}" is an inline script, which terminal policy does not run, and rewording it will not help. To try code, write it to a file with create_files (for example .agent/scratch/check.mjs) and run it with run_command {command: "${commandName}", args: [".agent/scratch/check.mjs"]}; to check behaviour that should stay checked, add a test to the project's test files and run that.`;
  }
  return `Command "${shown}" is gated by terminal policy (shell interpreters, inline scripts, recursive or forced deletes, installs, pushes and uploads) and was not run. Use a direct command that does not need those, or ask the user to run it.`;
}

export async function runCommand(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  let commandName = str(call.input.command).trim();
  if (!commandName) return { content: 'run_command requires "command".', isError: true };
  let args = Array.isArray(call.input.args)
    ? call.input.args.filter((a): a is string => typeof a === 'string')
    : [];
  // Models often send a whole line as the command ("npm test"), with or without separate args;
  // without a shell that would spawn a program literally named "npm test".
  if (/\s|[|&;<>`]/.test(commandName)) {
    // "a && b": run each part as its own command (each policy-checked), stopping at the first failure.
    const chain = args.length === 0 ? splitAndChain(commandName) : null;
    if (chain) {
      const sections: string[] = [];
      let last: ToolExecutionResult | null = null;
      for (const [index, part] of chain.entries()) {
        const step = await runCommand(
          host,
          { ...call, input: { ...call.input, command: part, args: [], background: false } },
          ctx,
        );
        sections.push(`--- step ${index + 1}/${chain.length}: ${part} ---\n${step.content}`);
        last = step;
        if (step.isError || step.parked) break;
      }
      return { ...last!, content: sections.join('\n\n') };
    }
    const split = splitCommandLine(commandName);
    if (!split.ok) {
      return {
        content: `run_command runs one program without a shell, so ${split.reason} is not supported. Run a single program with its arguments (for example command "npm", args ["test"]). ${shellOperatorAdvice(split.reason)}`,
        isError: true,
        recoverable: true,
      };
    }
    commandName = split.command;
    args = [...split.args, ...args];
  }
  const command: TerminalCommand = {
    kind: 'shell',
    command: commandName,
    args,
    cwd: str(call.input.cwd) ? path.resolve(ctx.root, str(call.input.cwd)) : ctx.root,
    reason: str(call.input.reason) || 'Agent-requested command.',
    timeoutMs: typeof call.input.timeoutMs === 'number' ? call.input.timeoutMs : 120_000,
  };

  // A path-scoped child (test-writer) can run code it wrote, so its write allowlist is a guardrail
  // for edit_file only. The real bound is autonomy: subagents never exceed the parent's level.
  const decision = host.decide('run_command', ctx.autonomy);
  if (decision.permission === 'blocked') {
    return {
      content: formatAutonomyBlockedToolMessage('run_command', ctx.autonomy, decision.reason),
      isError: true,
      recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
    };
  }
  if (decision.permission === 'approval_required') {
    const parked = await host.parkApproval(call, ctx, 'run_command', decision.reason);
    if (parked) return parked;
  }
  if (
    ctx.autonomy !== 'full_access_local' &&
    isRiskyTerminalCommand(command, { modelIssued: true })
  ) {
    return {
      content: gatedCommandMessage(commandName, args),
      isError: true,
      recoverable: true,
    };
  }

  if (call.input.background === true) {
    const job = startBackgroundJob([commandName, ...args].join(' '));
    const notify = str(call.input.notifyOnOutput);
    void ctx.terminal
      .runStreaming(
        command,
        ctx.root,
        (chunk) => {
          const next = appendJobOutput(job.jobId, chunk.chunk);
          if (next && matchNotifyPattern(next.output, notify)) {
            void ctx.emitRuntime('job.notify', { jobId: job.jobId, command: next.command });
          }
        },
        ctx.signal,
        { allowRisky: ctx.autonomy === 'full_access_local' },
      )
      .then(() => {
        completeJob(job.jobId);
      });
    return {
      content: `Started background job ${job.jobId}. Notify pattern: ${notify || '(none)'}.`,
    };
  }

  const result = await ctx.terminal.run(command, ctx.root, ctx.signal, {
    allowRisky: ctx.autonomy === 'full_access_local',
  });
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: result.output,
    summary: `${result.command}: ${result.status}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact, `${result.command}: ${result.status}`);
  const preview = clipHeadTail(result.output, MAX_TOOL_OUTPUT, artifact.artifactId);
  return {
    content: `[${result.status}] ${result.command}\nartifactId: ${artifact.artifactId}\n\n${preview || 'Command succeeded with no output (exit 0).'}`,
    // A skipped command never ran (circuit breaker, needs approval, bad cwd, cancelled); reporting it
    // as a success let the model assume the work had been done.
    isError: result.status !== 'passed',
    recoverable:
      result.status === 'skipped' ||
      (result.status === 'failed' && isValidationLikeCommand(result.command, result.output)),
    command: result.command,
    artifactId: artifact.artifactId,
  };
}

export async function ensureTerminalDecision(
  host: ToolHost,
  toolName: string,
  ctx: CodeAgentContext,
  call?: ToolCall,
): Promise<ToolExecutionResult | null> {
  const decision = host.decide(toolName, ctx.autonomy);
  if (decision.permission === 'auto') return null;
  if (call && decision.permission === 'approval_required')
    return host.parkApproval(call, ctx, toolName, decision.reason);
  return {
    content: formatAutonomyBlockedToolMessage(toolName, ctx.autonomy, decision.reason),
    isError: true,
    recoverable: isAutonomyPolicyFailureRecoverable(ctx.autonomy, decision.permission),
  };
}

export async function terminalStart(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_start', ctx, call);
  if (gated) return gated;
  const cwdInput = str(call.input.cwd);
  const cwd = cwdInput ? path.resolve(ctx.root, cwdInput) : ctx.root;
  if (
    cwd !== ctx.root &&
    !cwd.startsWith(`${ctx.root}${path.sep}`) &&
    ctx.autonomy !== 'full_access_local'
  ) {
    return {
      content:
        'terminal_start cwd escapes workspace root; use full_access_local for trusted broader access.',
      isError: true,
    };
  }
  const session = createPtySession(
    cwd,
    Number(call.input.cols) || 100,
    Number(call.input.rows) || 30,
    ctx.runId,
  );
  await ctx.emitRuntime('terminal.started', {
    sessionId: session.id,
    cwd,
    shell: session.pty.process,
  });
  ctx.contextLedger?.add({
    kind: 'terminal',
    summary: `Started PTY session ${session.id}`,
    status: 'pending',
  });
  return {
    content: `Started terminal session ${session.id} (${session.pty.process}) in ${cwd}. Use terminal_write, terminal_read, terminal_wait, terminal_signal, and terminal_close.`,
  };
}

export async function terminalWrite(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_write', ctx, call);
  if (gated) return gated;
  const sessionId = str(call.input.sessionId);
  const data = str(call.input.data);
  if (!writePtySession(sessionId, data))
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  await ctx.emitRuntime('terminal.output', { sessionId, stream: 'stdin', chunk: data });
  return { content: `Wrote ${data.length} byte(s) to ${sessionId}.` };
}

export async function terminalRead(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  const snapshot = readPtySession(
    sessionId,
    Number(call.input.maxChars) || MAX_TOOL_OUTPUT,
    call.input.clear === true,
  );
  if (!snapshot)
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: snapshot.output,
    summary: `PTY ${sessionId}: ${snapshot.exited ? 'exited' : 'running'}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact);
  return {
    content: clip(
      `sessionId: ${sessionId}\nstatus: ${snapshot.exited ? `exited (${snapshot.exitCode ?? 'unknown'})` : 'running'}\nartifactId: ${artifact.artifactId}\n\n${snapshot.output || '(no output yet)'}`,
    ),
  };
}

export async function terminalWait(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  const snapshot = await waitForPtySession(sessionId, {
    pattern: str(call.input.pattern) || undefined,
    timeoutMs:
      typeof call.input.timeoutMs === 'number'
        ? Math.max(250, Math.min(600_000, call.input.timeoutMs))
        : 30_000,
  });
  if (!snapshot)
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  const artifact = await writeAgentArtifact({
    projectRoot: ctx.root,
    runId: ctx.runId,
    kind: 'terminal_log',
    content: snapshot.output,
    summary: `PTY wait ${sessionId}: ${snapshot.matched ? 'matched' : snapshot.exited ? 'exited' : 'timeout'}`,
  });
  ctx.artifacts.set(artifact.artifactId, artifact);
  ctx.contextLedger?.addArtifact('terminal', artifact);
  return {
    content: clip(
      `sessionId: ${sessionId}\nmatched: ${snapshot.matched}\nexited: ${snapshot.exited}\nexitCode: ${snapshot.exitCode ?? 'n/a'}\nartifactId: ${artifact.artifactId}\n\n${snapshot.output || '(no output)'}`,
    ),
    isError: !snapshot.matched && !snapshot.exited,
    recoverable: true,
  };
}

export async function terminalSignal(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const gated = await ensureTerminalDecision(host, 'terminal_signal', ctx, call);
  if (gated) return gated;
  const sessionId = str(call.input.sessionId);
  const signal = ['SIGINT', 'SIGTERM', 'SIGKILL'].includes(str(call.input.signal))
    ? (str(call.input.signal) as 'SIGINT' | 'SIGTERM' | 'SIGKILL')
    : 'SIGTERM';
  if (!signalPtySession(sessionId, signal))
    return { content: `Unknown terminal session: ${sessionId}`, isError: true, recoverable: true };
  return { content: `Sent ${signal} to ${sessionId}.` };
}

export async function terminalClose(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const sessionId = str(call.input.sessionId);
  disposePtySession(sessionId);
  await ctx.emitRuntime('terminal.exited', { sessionId, closedByAgent: true });
  return { content: `Closed terminal session ${sessionId}.` };
}
