# Running Codoptic in CI with no server

`codoptic exec --no-server` runs one task in the job itself. It starts no server and sends nothing over HTTP, so a CI
runner needs only the checkout, Node and the provider key.

```bash
node bin/codoptic.mjs exec --no-server --cwd . --mode code --autonomy approval_required --output-format json "fix the failing test"
```

The run uses the same routes, runtime and permission rules as the server, so what it may do is the same.

## What happens with no one to answer

- **An approval** is declined at once. The agent is told the step was refused and finishes without it. The run exits
  with code 3 and names what was declined in `permission_denials`.
- **A question** gets one answer: the agent is told nobody is there and decides itself. A question it asks again
  stops the run with code 5.
- **The change review** is confirmed by the run itself, and validation then runs. A headless run keeps its changes
  without a person reviewing them, so check the result in the job output or the pull request before merging.
- **`--on-approval wait`** and **`--base-url`** cannot be used with `--no-server`. The first needs a browser to answer;
  the second names a server that is not there.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Failed |
| 2 | Usage error |
| 3 | Stopped for an approval that was declined |
| 4 | A request failed: the server could not be reached, or with `--no-server` an in-process request failed |
| 5 | Stopped to ask a question again after the default answer |
| 124 | Timed out and cancelled |
| 130 | Cancelled |

`--output-format json` prints one result object on standard output. It has the same fields as the server run:
`subtype`, `exit_code`, `result`, `permission_denials`, `num_tool_calls` and the run id.

## Keys and state

- Give the job only the key for the provider the run uses, from a repository secret. The default provider is
  `freerouter`, which reads `FREE_ROUTER_API_KEY`. Other providers read their own variable, for example
  `NVIDIA_NIM_API_KEY` or `OPENAI_API_KEY`.
- The run keeps its state in `~/.codoptic` unless `CODOPTIC_STATE_DIR` is set. Point it at a folder in the job, as the
  example does, so nothing is kept between runs.

## Example workflow

`examples/github-actions/codoptic-exec.yml` is a manual workflow with read-only permissions. It is kept outside
`.github/workflows`, so it never runs in the Codoptic repository. Copy it to `.github/workflows/` in a repository that
should run it. It assumes the repository has `bin/codoptic.mjs`, so it is a Codoptic checkout.

The actions are pinned by version, as this repository pins them. Replace each pin with the full commit hash once you
have verified it. The job never pushes. Add a step to publish `codoptic-result.json` if you want to keep it.

## How it is tested

`lib/code-space/cli/__tests__/execNoServer.test.ts` runs a task and an approval with no server and with the model
replayed from a recording. It fails if the run makes a network call. The independent check after a run is a model
call the recording does not cover, so the test replaces that check and says so in its note.
