# Audit: Code Space chat/agent UI (haiku sub-agent, read-only, unverified by build)

Source: components/code-space/CodeSpaceWorkspace.tsx (809 lines at 4ca71b8; the line ranges in U10 below predate a split and are stale), AgentPanel.tsx, agentRunFeed.ts, ToolApprovalCard.tsx.

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| U1 | High | Workspace:2199-2255, 2885 | No resume. `lastEventIdRef` is stored, never sent; client never calls /runs/[runId]/stream, /events or /wake. Dropped stream or reload shows "stream ended without a terminal completion event" while the server run continues unseen. | Reconnect with Last-Event-ID on drop |
| U2 | High | :3219-3230, :2877 | Stop posts cancel as `void fetch` with no ok check; user stop surfaces as a red "aborted" error/`blocked`. | Await cancel, tag user stops `cancelled` |
| U3 | High | :958-975 | Edit prompt: checkpoint restore `.catch(()=>null)`, then chat truncates regardless: chat rewinds while files stay changed. | Abort edit unless restore ok |
| U4 | High | :3209-3216; AgentPanel:418,743 | Steer has no ok check; composer clears before request resolves; message lost on failure. | Await, restore draft on failure |
| U5 | High | :645-661, :2508-2526 | Every text_delta clones the session list, rebuilds messages and writes the whole session to IndexedDB. | Buffer per animation frame, debounce persistence |
| U6 | Med | :2380, :2686, :2373 | terminalStream unbounded concat; malformed SSE lines silently dropped. | Cap buffer, count drops |
| U7 | Med | agentRunFeed.ts:17-22 | appendPatchHistory uncapped (feed capped at 220). | Same cap |
| U8 | High | Workspace (20 fetch calls) | Only the two agent streams use AbortController; none has a timeout; :944 no ok check; :518 no abort on project switch. | fetchWithTimeout tied to unmount/project switch |
| U9 | Med | :664-678 | Effect calls three setters synchronously (set-state-in-effect). | Key prop / derive |
| U10 | Med | :355-4223 | 54 useState, 22 useRef, 24 useEffect in one component. Proposed modules: helpers 132-354; session store 620-760; file I/O 1000-1700; git/graph 518-545,940-960; patches 1830-2000; agent stream 2040-2420; validation stream 2930-3190; run controls; render 3300-4223. | Extract stream + validation as tested reducers first |
| U11 | Med | ToolApprovalCard:83-107 | Focus lost after approve/reject; no keyboard approve. | Move focus on resolution |
| U12 | Med | AgentPanel:788 | No aria-live regions; Stop is 8.5px with no shortcut. | Polite status region, stop shortcut |
| U13 | Med | :2870-3225 | No cancelled/offline/rate-limited statuses; no navigator.onLine handling. | Add statuses |
| U14 | Med | tests | No tests for stream loops, cancel, rewind, approvals, ToolApprovalCard, CodeSpaceTerminal. | Test extracted reducers |

Unverified: token display shows counts, no cost (TokenUsageSpinbar.tsx:32-33); keyboard shortcuts absent.
