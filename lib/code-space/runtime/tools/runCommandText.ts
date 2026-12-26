/** Shared model-facing description of run_command (registry and code-mode spec). */
export const RUN_COMMAND_DESCRIPTION = [
  'Run a shell command (bash -c) in the project and return its exit code, duration and output.',
  'Pipes, &&, ||, ;, redirects, globs, $(...) and here-documents all work. The working directory is the project root unless cwd is given; prefer cwd or paths over cd.',
  'Use it for git, package scripts, tests, builds, linters, and quick checks (e.g. "npm test 2>&1", "git log --oneline -20 -- src/x.ts", "python3 -m pytest -q").',
  'Temporary files go in $TMPDIR, a folder that belongs to this run (npm, node, python and mktemp use it already). A path elsewhere under /tmp asks the person first.',
  'Do not use it to read, search or edit files: read_file, search_text, glob and edit_file are faster and show the user what changed.',
  'Output over about 24,000 characters keeps its head and tail, and the full log is saved and readable with read_artifact, so a test or build run needs no | head or | tail: one run shows both ends, and its own exit code. When a stage of a pipe other than the last fails, the result lists every stage\'s exit code. Default timeout 2 minutes, max 10; use background:true for servers and watchers, then job_output.',
  'Each part of a compound command is checked by policy: catastrophic commands and any access to the Codoptic API token or approval state are refused. Reads of credential files (for example .env or ~/.ssh) and network commands are not refused or prompted separately; the user chose unprompted shell access for them. Installs, publishes, pushes, history rewrites and writes outside the project need approval unless the user granted full access.',
].join(' ');
