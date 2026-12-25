# Agent bench

Runs fixed tasks against a running Codoptic server, grades each end state with hidden checks, and writes results you can compare over time. Results and recorded frames go to `scripts/agent-bench/results/`, which is git-ignored.

## Commands

```bash
# Prove every grader fails on the fixture and passes on the reference solution (no model needed)
npx tsx scripts/agent-bench/run.ts --selfcheck

# Live run (needs a running server and a token; costs quota)
npx tsx scripts/agent-bench/run.ts --base-url http://127.0.0.1:3200 --label <name> --repeat 3 --record

# Offline: re-read recorded frames through the same reader as a live run. No server, no model, no quota.
npx tsx scripts/agent-bench/run.ts --replay scripts/agent-bench/results/frames/<name> --label <name>-replay

# One Markdown table for one label, or two (first is the baseline, second the candidate)
npx tsx scripts/agent-bench/report.ts <baseline> <candidate> --out <name>

# Tests, including the offline replay (part of `npm test`, so CI runs them)
npx vitest run scripts/agent-bench
```

## Repeats and comparison

- `--repeat N` runs each task N times. The summary gives every attempt's score (P pass, F fail, O outage), the median and range of seconds and tool calls, and the pass rate over counted attempts.
- Two labels are compared per task with Fisher's exact test (two-sided, alpha 0.05, `stats.ts`). The verdict is only `better`, `worse` or `can't tell`. A clean split needs 4 repeats per label to reach p ≤ 0.05. With 3 per label the best possible result is p = 0.10, so 3 against 3 can never be significant. The report also says how many repeats the observed rates would need.
- A label that mixes models, or two labels with different models, gets a warning. A difference may then come from the model.

## Provider outages

An attempt that ends on a provider outage is reported as `O`, is not a pass or a fail, and is excluded from the pass rate. The outage kind comes from fields on the events, never from message text:

| Kind | Meaning |
| --- | --- |
| `rate_limit` | HTTP 429 |
| `upstream` | HTTP 5xx |
| `model_missing` | HTTP 404, or the model is not entitled |
| `no_first_token` | The stream stalled with no data |
| `gateway_limit` | HTTP 402 or 413, or the key pool is exhausted |

The server sets the kind on `turn.retried` (a turn the run recovered from) and on `run.failed` (an attempt that ended on the outage). See `providerFailureKind` in `lib/agent/providers/retry.ts`. Each outage attempt is retried up to `--outage-retries` times (default 2) with a wait that doubles from `--outage-wait-ms` (default 30 s). After `--outage-stop` attempts in a row (default 3) the run stops early and reports how many were not run. A real agent failure is never tagged an outage.

## Time split and counts

Each Codoptic attempt is split into model time (summed `model.turn` durations), tool time (tool start to result), person time (an ask tool, or an approval card until the next event) and harness time (what is left of wall time). A part is `null` when the frames cannot support it. It is never reported as zero. The summary also shows turns, repeated `read_file` calls, write calls, the model that answered each turn, tokens and cost. Old result files lack some of these fields; the report shows them as "not recorded".

External CLIs (Claude Code, Codex, OpenCode) are run by `external.ts` and are not split by time; their logs are not parsed here.

## Files

- `run.ts`: CLI for live runs, replay and self-check.
- `runTask.ts`: one attempt against the server. `metrics.ts`: the reader that turns frames into counts and the time split. `replay.ts`: recording and offline replay.
- `attempts.ts`: the queue, retry and early stop. `summary.ts`: the summary and the provider-down rule. `stats.ts`: medians, ranges and the exact test.
- `report.ts`: the Markdown table.
