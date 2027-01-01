import path from 'node:path';
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest';
import { setFreeBytesForTests } from './lib/costudio/freeSpace';
import { endTestFolder, startTestFolder } from './lib/test-support/tempFolders';

// This test file's own temporary folder. Runtime stores default to <cwd>/.codoptic-cache; they go in it too, out of the developer's cache.
const cacheRoot = startTestFolder();
function useTestFolders() {
  process.env.CODE_SPACE_SERVER_STORE_PATH ||= path.join(cacheRoot, 'server-store.json');
  process.env.CODE_SPACE_PENDING_VALIDATION_PATH ||= path.join(cacheRoot, 'pending-validations.json');
  process.env.CODE_SPACE_EVENT_STORE_DIR ||= path.join(cacheRoot, 'events');
  process.env.CODE_SPACE_PLAN_THREAD_DIR ||= path.join(cacheRoot, 'plan-threads');
  process.env.CODE_SPACE_SESSION_THREAD_DIR ||= path.join(cacheRoot, 'session-threads');
  process.env.CODOPTIC_STATE_DIR ||= path.join(cacheRoot, 'project-state');
  // A test that asks for the API token writes it to a file, by default the one a running app's scripts read (30 Dec 2026).
  process.env.CODOPTIC_API_TOKEN_FILE ||= path.join(cacheRoot, 'api-token');
  // The person's own tool servers, their sign-ins and their approvals. Two tests replaced the whole server list in the developer's
  // ~/.codoptic on every run (31 Dec 2026).
  process.env.CODOPTIC_USER_MCP_FILE ||= path.join(cacheRoot, 'home', 'mcp.json');
  process.env.CODOPTIC_MCP_TOKEN_STORE ||= path.join(cacheRoot, 'home', 'mcp-tokens.json');
  process.env.CODOPTIC_TRUST_FILE ||= path.join(cacheRoot, 'home', 'trust.json');
  process.env.CODOPTIC_AGENTS_DIR ||= path.join(cacheRoot, 'home', 'agents');
  process.env.CODOPTIC_WORKFLOWS_DIR ||= path.join(cacheRoot, 'home', 'workflows');
}
useTestFolders();
// A test that sets one of these for itself deletes it when it is done, and the next one then wrote into the developer's own
// ~/.codoptic: hundreds of throwaway projects by 27 Dec 2026.
beforeEach(useTestFolders);
afterEach(useTestFolders);
afterAll(endTestFolder);

// Making a picture, a clip or a film is refused on a full disk. On a Mac with little space left 26 tests of other things failed for that.
setFreeBytesForTests(100 * 1024 ** 3);

// Document tests write real Office files and have LibreOffice draw them. One takes about 5 s alone and passed 30 s when several test
// runs shared the Mac (three times on 31 Dec 2026, a different test each time). What they check is not changed by waiting longer.
if (expect.getState().testPath?.includes('/lib/documents/')) vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
