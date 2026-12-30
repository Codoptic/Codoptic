import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach } from 'vitest';

// Runtime stores default to <cwd>/.codoptic-cache; keep test runs out of the developer's real cache.
const cacheRoot = mkdtempSync(path.join(os.tmpdir(), 'codoptic-test-cache-'));
function useTestFolders() {
  process.env.CODE_SPACE_SERVER_STORE_PATH ??= path.join(cacheRoot, 'server-store.json');
  process.env.CODE_SPACE_PENDING_VALIDATION_PATH ??= path.join(cacheRoot, 'pending-validations.json');
  process.env.CODE_SPACE_EVENT_STORE_DIR ??= path.join(cacheRoot, 'events');
  process.env.CODE_SPACE_PLAN_THREAD_DIR ??= path.join(cacheRoot, 'plan-threads');
  process.env.CODE_SPACE_SESSION_THREAD_DIR ??= path.join(cacheRoot, 'session-threads');
  process.env.CODOPTIC_STATE_DIR ??= path.join(cacheRoot, 'project-state');
  // A test that asks for the API token writes it to a file, by default the one a running app's scripts read (30 Dec 2026).
  process.env.CODOPTIC_API_TOKEN_FILE ??= path.join(cacheRoot, 'api-token');
}
useTestFolders();
// A test that sets one of these for itself deletes it when it is done, and the next one then wrote into the developer's own
// ~/.codoptic: hundreds of throwaway projects by 27 Dec 2026.
beforeEach(useTestFolders);
afterEach(useTestFolders);
afterAll(() => rmSync(cacheRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
