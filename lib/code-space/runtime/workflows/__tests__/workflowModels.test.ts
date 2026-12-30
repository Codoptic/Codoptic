// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWorkflow, type WorkflowEvent } from '../workflowEngine';
import { parseWorkflow } from '../workflowFormat';

// A step reports the model that actually answered it. The model is said when it changes, not on every step.

let runsDir: string;
beforeEach(async () => {
  runsDir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-models-'));
});
afterEach(async () => {
  await rm(runsDir, { recursive: true, force: true });
});

const text = `---\nname: two\ndescription: Two read steps\n---\n\n## first\nRead the project.\n\n## second\n- needs: first\nSummarise it.\n`;

describe('the model of each step', () => {
  it('records the model that answered each step, and says it once when it does not change', async () => {
    const parsed = parseWorkflow(text);
    if (!parsed.ok) throw new Error('fixture');
    const events: WorkflowEvent[] = [];
    await runWorkflow({
      workflow: parsed.workflow,
      inputs: {},
      runsDir,
      runner: {
        async spawn(request) {
          return { role: request.role, summary: 'ok', success: true, toolCalls: 1, models: ['google/gemini-3.5-flash-lite'] };
        },
      },
      onEvent: (event) => events.push(event),
    });
    const done = events.filter((event) => event.state === 'done');
    expect(done.map((event) => event.node)).toEqual(['first', 'second']);
    expect(done[0]!.model).toBe('google/gemini-3.5-flash-lite');
    expect(done[1]!.model).toBeUndefined();
  });
});
