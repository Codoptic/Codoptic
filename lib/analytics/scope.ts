import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The run whose work is going on. A reply asked for deep inside a run (its check, its judge, a picture it looked at) belongs to that
 * run without each of them being told: 325 replies of one benchmark's checks were counted for no project and no run.
 */
export const usageScope = new AsyncLocalStorage<{ project?: string; runId?: string; sessionId?: string }>();
