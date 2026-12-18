import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Runtime stores default to <cwd>/.codoptic-cache; keep test runs out of the developer's real cache.
const cacheRoot = mkdtempSync(path.join(os.tmpdir(), 'codoptic-test-cache-'));
process.env.CODE_SPACE_EVENT_STORE_DIR ??= path.join(cacheRoot, 'events');
process.env.CODE_SPACE_PLAN_THREAD_DIR ??= path.join(cacheRoot, 'plan-threads');
process.env.CODE_SPACE_SESSION_THREAD_DIR ??= path.join(cacheRoot, 'session-threads');
process.env.CODOPTIC_STATE_DIR ??= path.join(cacheRoot, 'project-state');
afterAll(() => rmSync(cacheRoot, { recursive: true, force: true }));
