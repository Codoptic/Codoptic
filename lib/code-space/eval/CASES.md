# Review eval cases

`npm run eval:review -- <cases-folder> --replay <recordings.json> [--rule <rule.txt>]` measures a review rule on past
changes. It prints each case, then precision and recall for the run without the rule and, with `--rule`, the run with it.

## Layout

One folder per past change, in the cases folder:

```
cases/
  <case-name>/
    case.json      required
    code/          optional: the files as the change left them. Reviewers read from here.
```

`case.json`:

```json
{
  "title": "Halve a number",
  "tolerance": 2,
  "diffs": [{ "file": "a.js", "diff": "+export const half = (n, d) => n / d;" }],
  "faults": [{ "file": "a.js", "line": 1, "note": "division by zero" }]
}
```

- `title`: one line, the change's name.
- `diffs`: the change, one entry per file, as unified diff text (the same form `git diff` prints).
- `faults`: the faults this change was later found to have. `line` is in the new file. Leave `faults` empty for a change with none.
- `tolerance` (optional, default 2): a shown finding within this many lines of a fault, in the same file, finds it.

A folder that does not match this layout stops the run, and the error names its `case.json`.

## Scoring

- A finding counts as shown only when the checker ruled it real, as the app shows it. Dismissed and unchecked findings are reported, not scored as shown.
- A shown finding that matches a fault not yet found finds it. Any other shown finding is a false report, including a second report of a fault already found.
- Precision is found divided by shown. Recall is found divided by all faults.

## Recordings

The command replays reviewer answers from `--replay` and makes no model call. A recording is a JSON object keyed by the
exact call (tool, prompt and change), written by `recordingAsk` in `recordings.ts` around a live reviewer. A call with no
recording stops the run with an error, so a changed rule must be recorded before it can be measured.
