# Audit: HTTP API surface and security (haiku sub-agent, read-only; V = reproduced by the lead on a local server with harmless inputs)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| A1 V | Critical | api/code-space/files/route.ts:108-135; lib/code-space/runtime/filePaths.ts:13-17; lib/security/pathGuard.ts | Read/write/delete of files across the home directory with no authentication. The denylist (.ssh .aws .config .gnupg) is checked on `rootPath` only, not the resolved child; no `.env` filter on read. Reproduced: `rootPath:/Users/<me>`, `path:Downloads/.../package.json` returned content. | Allow-list of registered project roots; re-apply denylist to resolved child; realpath |
| A2 V | Critical | api/code-space/terminal/route.ts:20-58; terminal/sessions/**; terminalPolicy.ts:69-71 | Unauthenticated command execution. Route calls terminalRunner.run without `modelIssued`, and the gate that flags shells applies only when modelIssued is true. Reproduced: `sh -c echo ...` executed with no approval. PTY routes give a raw login shell. | Auth token on all /api; modelIssued:true; sandbox |
| A3 | Critical | api/code-space/agent/route.ts:78-103; agentRuntime.ts:125; permissionManager.ts:65-68; toolExecutor.ts:1507 | Client sets `autonomy`; `full_access_local` auto-approves every tool and skips the risky-command gate. | Take autonomy from server config |
| A4 | High | tool-calls/[toolCallId]/approve/route.ts | Approval gate has no auth; any same-origin caller can approve parked calls incl. session-wide scope. | User-only UI token |
| A5 | High | lib/security/pathGuard.ts:6-50 | Denylist not allow-list; prefixes omit /private /root /opt /Volumes; lexical only, no realpath. | Server allow-list + realpath |
| A6 | High | projects/[projectId]/file/route.ts:20-60 | No symlink check (files route has isRealPathInside, this does not). | Add realpath check |
| A7 | High | checkpoints/restore/route.ts:15-41 (+ by-run) | snapshotRef read from any path; writes/rm use lexical containment. | Server-owned snapshot store; realpath |
| A8 V | High | proxy.ts:4-13; lib/security/requestGuard.ts:37-70 | Only Host/Origin/Sec-Fetch-Site checks; no authentication. Non-browser clients can omit Origin and send Host: localhost. **`next start` listened on `*:3200` (all interfaces)**; package.json has no -H. | Per-launch bearer token; bind 127.0.0.1 |
| A9 | Med | api/local-model/test/route.ts:9-35 | SSRF: any baseUrl fetched with caller's key as Bearer; no timeout/size cap; raw error text (port-probe oracle). | Restrict host/port, timeout, generic errors |
| A10 | Med | all routes | No rate limit/concurrency cap; PTY cap 16 evicts the oldest session (can kill the user's active shell). | Per-client caps -> 429 |
| A11 | Med | all routes | No body size cap; req.json() unbounded. | Byte limit while reading |
| A12 | Med | ~16 route files | No zod validation (checkpoints restore, git/diff, git/status, tree, search, sessions/[sessionId]). | Schema on every body/query |
| A13 | Low | various | Inconsistent error envelopes/status codes; raw err.message returned. | One envelope + status map |

Checked, not findings: no research_web route; repo import limited to https github.com/owner/repo; no CORS headers set.
