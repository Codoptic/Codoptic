# Local-only deployment

Status: decided (relayed from the user on the audit peer thread, 2026). Code Space is a single-user app for the machine it runs on.

## What this means

- **One user, one machine.** There are no user accounts and no per-user ownership checks on `/api` routes. Routes that take a run, session or tool-call id do not check who owns it. This is accepted for a local app and must be revisited before any multi-user or hosted mode.
- **Loopback only.** `npm run dev` and `npm start` go through `scripts/local-server.mjs`, which refuses any bind other than `127.0.0.1`, `localhost` or `::1`. Set `CODOPTIC_ALLOW_NON_LOOPBACK=1` only on purpose.
- **Per-launch token.** Every `/api` call needs the token from `.codoptic-cache/api-token` (mode 0600), the browser cookie, or `CODOPTIC_API_TOKEN`. The agent's own shell is blocked from reading the token file by the command policy (`TOKEN_REFERENCE` in `lib/code-space/runtime/shell/policy.ts`), but that is a policy, not a sandbox: the agent runs as the same OS user.
- **Host and origin checks.** `lib/security/requestGuard.ts` refuses non-loopback Host headers and cross-site browser requests (DNS rebinding and CSRF).

## Policy on the write and run routes

- `POST /api/code-space/terminal` judges every command with the agent's shell policy. Denied commands return 403. Commands that need approval return 409 `approval_required`.
- `POST /api/code-space/files` refuses writes into `.git` and credential folders (`isProtectedWriteTarget`, `lib/security/pathGuard.ts`) for write, delete, rename and duplicate. Editing a project file, including a local `.env`, stays allowed.
- Project roots under `~/Library` are refused, except iCloud Drive folders under `~/Library/Mobile Documents`.

## Accepted gaps under this decision

- `terminal/sessions` opens an interactive shell in any guarded project root with no command policy. It is the user's own terminal in the local UI; the agent reaches it only through the token, which its shell cannot read.
- Any caller that has the token can run any route. That is the whole gate.
- Agent-supplied endpoints (`agent/route.ts` with a caller API key) can reach loopback or LAN hosts. Tracked as API-5 in the audit log.

## When this decision must be revisited

Before any hosted, shared or multi-user mode: add authentication, per-user ownership on every id-keyed route, and a real sandbox for the agent.
