import { describe, expect, it } from 'vitest';
import { appendInstructionToPrompt, buildPlanImplementationPrompt, extractBuildPlanPath } from '../planBuild';

describe('plan build prompt helpers', () => {
  it('appends instruction preferences as a separate prompt section', () => {
    const result = appendInstructionToPrompt('Implement the requested feature.', 'Prefer small patches.');

    expect(result).toContain('Implement the requested feature.');
    expect(result).toContain('Additional instruction for user customization:');
    expect(result).toContain('Prefer small patches.');
  });

  it('leaves the prompt unchanged when no instruction is set', () => {
    expect(appendInstructionToPrompt('Implement the requested feature.', '   ')).toBe(
      'Implement the requested feature.',
    );
  });

  it('keeps the plan helper focused on the source plan file', () => {
    const prompt = buildPlanImplementationPrompt('.agent/plans/demo.md');

    expect(prompt).toContain('Build from the approved plan at .agent/plans/demo.md.');
    expect(prompt).toContain('New Implementations');
    expect(prompt).toContain('create_files/create_directory');
  });
});

describe('extractBuildPlanPath only accepts real in-project plan files (audit P12)', () => {
  it.each([
    ['Build from the approved plan at .agent/plans/p1.md.', '.agent/plans/p1.md'],
    ['Build from the approved plan at `docs/plan.md`, then test', 'docs/plan.md'],
    ['plan at .agent\\plans\\p2.json', '.agent/plans/p2.json'],
    ['PLAN AT /.agent/plans/p3.md', '.agent/plans/p3.md'],
  ])('reads %s', (prompt, expected) => {
    expect(extractBuildPlanPath(prompt)).toBe(expected);
  });

  it.each([
    'Make a plan at least for auth',
    'we need a plan at the start of the sprint',
    'what is our plan at 5pm?',
    'Build from the approved plan at ../../etc/passwd',
    'plan at .agent/plans/../../secret.md',
    'plan at notes',
    'no path here',
  ])('ignores %s', (prompt) => {
    expect(extractBuildPlanPath(prompt)).toBeNull();
  });
});
