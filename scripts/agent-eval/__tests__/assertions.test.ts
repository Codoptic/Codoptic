import { describe, expect, it } from 'vitest';
import { ranRealValidation, producedFileChanges, noVerifiedWithoutChanges } from '../lib/assertions';
import type { RunResult } from '../lib/sse';

const run = (events: Array<Record<string, unknown>>) => ({ events, text: '' }) as unknown as RunResult;
const validation = (command: string, status: string) => ({ type: 'validation_result', command, status });

describe('ranRealValidation', () => {
  it.each(['npm test', 'npm run typecheck', 'npx vitest run', 'node --test', 'python3 -m pytest -q', 'go test ./...', 'cargo check'])('counts %s', (command) => {
    expect(ranRealValidation(run([validation(command, 'passed')])).ok).toBe(true);
  });

  it('counts a validation that ran and failed (it was real)', () => {
    expect(ranRealValidation(run([validation('npm test', 'failed')])).ok).toBe(true);
  });

  it.each(['node -e "process.exit(0)"', 'node --eval 1', 'python3 -c "print(1)"', 'node', 'go version', 'echo npm test passed', 'true # vitest'])('does not count %s', (command) => {
    expect(ranRealValidation(run([validation(command, 'passed')])).ok).toBe(false);
  });

  it('does not count skipped or missing results', () => {
    expect(ranRealValidation(run([validation('npm test', 'skipped')])).ok).toBe(false);
    expect(ranRealValidation(run([])).ok).toBe(false);
  });
});

describe('other checks', () => {
  it('producedFileChanges needs at least one applied or proposed file', () => {
    expect(producedFileChanges(run([])).ok).toBe(false);
    expect(producedFileChanges(run([{ type: 'file_applied' }])).ok).toBe(true);
  });
  it('flags a verified run that changed nothing', () => {
    expect(noVerifiedWithoutChanges(run([{ type: 'supervisor_verdict', status: 'verified' }, { type: 'agent_done', filesChanged: [] }])).ok).toBe(false);
  });
});
