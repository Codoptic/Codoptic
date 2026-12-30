/**
 * The Settings test button. It says what it will do before it does it: one small picture, with the model and the cost. A paid
 * model is never run from the test button unless the person has approved its cost in the same step.
 */
import { chooseRoute, type Availability, type Route } from './catalog';
import { planImage, startIfFree } from './service';
import { approveJob, runJob, type RunnerDeps } from './runner';
import type { JobRecord } from './store';

export const TEST_PROMPT = 'A small plain blue square on a white background.';

export interface TestPlan {
  ready: boolean;
  /** The sentence shown before the button is pressed. */
  message: string;
  route?: Route;
  reason?: string;
}

const money = (usd: number): string => `$${usd.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`;

export function describeTestPicture(avail: Availability): TestPlan {
  const route = chooseRoute({ op: 'generate', references: [], count: 1 }, avail);
  if ('error' in route) return { ready: false, message: `No picture model can be tested yet. ${route.error}`, reason: route.error };
  const cost = route.tier === 'paid'
    ? route.estimate.totalUsd === null ? 'Its price is not confirmed, so the cost is unknown.' : `It costs about ${money(route.estimate.totalUsd)}.`
    : 'It costs nothing.';
  return {
    ready: true,
    route,
    message: `This will make one picture with ${route.model.label} and save it in Codoptic's picture folder. ${cost}`,
  };
}

/** Runs the test. A paid route needs `approved`: the cap the person saw, or null for an unknown price they accepted. */
export async function runTestPicture(deps: RunnerDeps & { availability: Availability; monthlyPaidCapUsd?: number }, approved?: { maxUsd: number | null }): Promise<{ ok: true; job: JobRecord } | { ok: false; message: string }> {
  const plan = describeTestPicture(deps.availability);
  if (!plan.ready || !plan.route) return { ok: false, message: plan.message };
  const planned = await planImage({ prompt: TEST_PROMPT, count: 1, format: 'png', model: plan.route.model.id }, 'settings', deps);
  if (!planned.ok) return { ok: false, message: planned.error };
  if (planned.planned.route.needsApproval) {
    if (!approved) return { ok: false, message: `${plan.message} Approve this cost to run the test.` };
    await approveJob(deps, planned.planned.job.id, approved.maxUsd);
    return { ok: true, job: await runJob(deps, planned.planned.job.id) };
  }
  return { ok: true, job: await startIfFree(planned.planned, deps) };
}
