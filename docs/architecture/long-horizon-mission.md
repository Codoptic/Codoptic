# Long-horizon mission record (design note)

Status: group A of the long-horizon durability work. Audit log: [audit-log.md](audit-log.md), "Long-horizon durability, group A".

## What it is

A mission is the work a session carries across messages, compactions and restarts. Its record lives at `projectStatePath(root, 'missions', sessionId, 'mission.json')`, outside the repository. It holds:

- `goal`: the first brief, clipped to 20,000 characters (head and tail kept, the cut marked).
- `decisions`, `directions`: what the user settled or asked for after the brief.
- `rejections`: actions the user refused. They are not retried unless the user asks.
- `blockers`: the run's open errors, replaced at each compaction.
- `openQuestions`: what is still unanswered; the model records and resolves them with `record_decision`.
- `budget`: turns, spend and agent running time used across the mission. The whole-mission limits count these across every message.

## Where it is read and written

| Event | Written | Read |
| --- | --- | --- |
| First message of a session | goal (only if empty) | |
| Follow-up message in a session | directions | |
| Summary compaction | blockers, rejections, turns used | block re-injected; decisions into the summary |
| Resume of a saved thread | | block inserted once after the system contract |
| Server start | runs left open marked failed | |

Writes go through one queue per mission file. Each write is an atomic temp-file rename. A failed mutator rejects only its own update. A file that cannot be parsed is moved aside as `mission.json.corrupt-<time>` and treated as absent.

## Compaction rules that keep the record useful

1. The brief is the first user message that is not a harness reload (the constitution, folder rules, the mission block, the todo board, a steering note, a compaction summary). Picking a reload as the brief copied the rules again from the second compaction on.
2. Harness reloads in the kept tail are dropped, because they are rebuilt fresh after each compaction.
3. A wipe that clears the read which carried a folder's rules puts the missing rules back once.

## Limits

- Decisions reach the record through `record_decision` and the store's API. A readable `SUMMARY.md` is generated beside `mission.json`; it is never read back.
- Running processes are not reattached after a restart. A run that was active is marked failed with a reason, and the user can send a message to continue from the saved thread.
- The mission id is the session id.
