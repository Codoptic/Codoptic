# Running and watching runs from the terminal

`codoptic` can do with a run what the Runs page does: see what is running and what waits for you, follow it live,
message it, stop it, and approve or decline what it waits for. It talks to a running Codoptic server (`npm run dev` or
`npm start` in the Codoptic folder). Start the server first; the commands say so when none answers.

`codoptic exec` starts runs (see [headless-ci.md](headless-ci.md)). The commands below act on runs that already exist.

## Commands

```bash
codoptic runs                          # what is running, waits for you, or finished lately (last day), all projects
codoptic runs --json                   # the same as JSON
codoptic follow a1b2c3d                # live words, tool calls, results, questions and approvals; ends with the outcome
codoptic follow                        # the run of this folder (or a list to choose from)
codoptic send a1b2c3d "Add a test"     # queued: the run reads it after its current step
codoptic send a1b2c3d "Stop" --now     # interrupts the current step and redirects the run
codoptic send a1b2c3d -                # words from standard input
codoptic answer a1b2c3d 2              # answer question 1 with its second option (one number per question)
codoptic answer a1b2c3d "use SQLite"   # or answer in words
codoptic stop a1b2c3d                  # stop; asks first if the run has worked for more than two minutes
codoptic approve a1b2c3d               # shows what will happen, then asks y/N
codoptic approve a1b2c3d 9f8e7d6 --yes # approves without a question, only because the id is named
codoptic decline a1b2c3d --reason "Use the existing helper"
codoptic completion zsh                # also bash and fish
```

Every command takes `--help`. `--base-url <url>` names a server other than `CODOPTIC_URL` or `http://127.0.0.1:3000`;
an address that is not this machine needs `--allow-remote`, because the API token is sent to it.

### Run ids

A run is named by its short id, shown by `codoptic runs`: the first seven characters of its id. As with git, any
unique start of the id works. If the start matches more than one run, the command lists the matches and stops.

## Following a run

`follow` prints the run as readable lines: the assistant's words, each tool call with a brief input, each result,
checks, the questions the run asked, and the approvals it waits for. A dropped connection is retried, and the stream
resumes from the last event that arrived, so nothing is printed twice.

Ctrl-C stops following and leaves the run going. The command says so and gives the line to follow it again.

On a terminal, a line at the bottom takes what the person types:

| Typed | Effect |
| --- | --- |
| `y` | approves the step the run waits for, once |
| `n` | declines it |
| a number, or several numbers | answers the questions (one number per question) |
| `/stop`, then `y` | stops the run |
| anything else | sent to the run as a message, read after its current step |

Following only approves a step once. To allow a step for the rest of the run, use `codoptic approve <run> <id> --for-run`,
which asks the page's second question first.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done (or the command worked) |
| 1 | the run failed, or the command could not do what was asked |
| 2 | usage: a missing run id, a bad option, or a confirmation a script must make by naming the step |
| 3 | following stopped because the run waits for an approval (not decided yet) |
| 4 | no server answered, or the connection did not come back |
| 5 | the run stopped to ask a question (answer it with `codoptic answer`) |
| 124 | timed out (`codoptic exec` only) |
| 130 | cancelled: Ctrl-C while following, or at a question the command was asking |

These match `codoptic exec`. See the table at the top of `lib/code-space/cli/exec.ts`.

## Approving and declining

`approve` does what the Runs page does, and asks the same questions:

- It prints the run, the step, its input and what will happen, then asks `Approve? [y/N]`.
- `--for-run` allows the step for the rest of the run, after a second question. It is offered only where the page offers
  "Allow for this run".
- A step that has to be set up on the person's Mac (`atMac`), and a trust or MCP server question (answered in Codoptic, `inCodoptic`), cannot be approved from the terminal. It can be declined.
- Approving also needs the Settings switch "Approve from the terminal and editors" (off by default, under the coding agent). With it off, `approve` says so, exits 3, and the run keeps waiting. Turning it on makes a secret that only approve accepts; turning it off deletes it. Declining needs only the API token.
- Limit: the secret is hidden from the shell under the macOS sandbox and under bubblewrap on Linux. Under Landlock on Linux, the file cannot be hidden and the port is not restricted (Landlock here handles files only), so a command can read the secret and approve while the switch is on. With the sandbox off, any command can read it too.
- In a script there is no one to ask, so `approve` refuses unless the approval's id is named with `--yes`:
  `codoptic approve <run> <approval-id> --yes`. `--yes` without an id is refused.
- `decline` needs no question. It tells the run why it was declined.

## Text from a run

A run can contain anything, including terminal control sequences that would move the cursor or change the window title.
Every string a run supplies is stripped of those sequences before it is printed, including in `--json` output. Colour is
used only on a terminal, and never when `NO_COLOR` is set.

## Shell completion

```bash
eval "$(codoptic completion zsh)"     # or save the output as _codoptic on your fpath
codoptic completion bash > ~/.local/share/bash-completion/completions/codoptic
codoptic completion fish | source
```

The completion asks `codoptic runs --ids` for run ids, so it works only while the server is running.

## Where the code is

- `scripts/codoptic.ts`: the entry point; `lib/code-space/cli/runTerminal.ts`: the terminal glue (connection options,
  typed lines, Ctrl-C).
- `lib/code-space/cli/runCommands.ts`: the commands; `follow.ts`: following a run; `runsView.ts`: the list and run ids;
  `runClient.ts`: the routes used; `terminalSafe.ts`: stripping and colour; `completion.ts`: the scripts.
- Tests: `lib/code-space/cli/__tests__/runCommands.test.ts`.
