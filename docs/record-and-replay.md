# Recording and replaying model turns

Whole-run tests can replay model replies from a cassette, so they need no live quota and no network.
The feature sits in the provider layer: `chatTurnWithToolsStream` in `lib/agent/providers/index.ts`, the
turn the Code-mode loop and the build list use. It is off unless an environment variable or test code turns
it on. No request, header or UI setting can reach it.

## Recording

Set `CODOPTIC_RECORD_DIR` to a directory. Every streamed model turn is appended to one JSONL file per
process, named `cassette-<start time>-<pid>.jsonl`. Each line holds:

- a fingerprint of the request: model, tool choice, tool names and input schemas, and each message's role
  and normalised content;
- the stream events and the final turn, or the error the turn ended with.

Before anything is written, secrets are redacted with the existing helpers. The file is created with mode
`0600`. A cancelled turn is not recorded.

## Replaying

Set `CODOPTIC_REPLAY_FILE` to a cassette. Each turn is answered from it in place of the network. Turns are
matched by fingerprint, not by position, so helpers running at the same time each take their own recorded
turn. Each recorded turn is used once.

If a request does not match anything left in the cassette, the turn fails with a message such as:

```
Replay turn 4 (code-run-check.cassette.jsonl) does not match the request. Nearest unused recorded turn is #4.
First difference: messages[7] (tool) text differs: recorded "...", now "...". Re-record the cassette if the change is intended.
```

Set only one of the two variables. Setting both is an error.

## What the fingerprint ignores

Tool-call and result ids, timestamps, UUIDs, durations (`111ms`), epoch-sized numbers, and absolute paths
under the working directory or the temp directory are replaced by placeholders before hashing. Secret values
are redacted first. Everything else in the message text counts.

## Tests

`withCassette({ record: file }, fn)` and `withCassette({ replay: file }, fn)` scope the same behaviour to one
test. `setLiveTurnForTests(fn)` replaces the network call, so a test can script the provider or make any
live call fail. These are for test code only.

The shipped cassette is `lib/code-space/runtime/__tests__/fixtures/code-run-check.cassette.jsonl`. It was
recorded from scripted turns for a Code-mode run that reads `src.ts`, edits it, runs `npm test` and completes.
`cassetteCodeRun.test.ts` replays it through the real `AgentRuntime` with no live call and no `fetch`.

That test passes `match: 'path'`: a turn also matches when the model has done the same things so far with the same
tools, so rewording a prompt does not break it. Adding or removing a tool still does.

To re-record after an intended change to the tools:

```
CODOPTIC_RERECORD_CASSETTE=1 npx vitest run lib/code-space/runtime/__tests__/cassetteCodeRun.test.ts -t "re-records"
```

Review the fixture diff before committing it.

## Limits

- Only the streamed turn is covered. `goalJudge.ts` calls the non-streamed `chatTurnWithTools` directly, so
  goal-mode judging is not recorded and still needs a live provider.
- Recording is per process unless test code sets a file with `withCassette`.
- A cassette depends on the repository state it was recorded in: a changed instruction file or file index
  changes the request, and replay then fails with the first difference.
- Replay does not fail when recorded turns are left unused. A test that needs an exact match should check
  that the unused count is zero (`CassetteReplayer.unused()`).
