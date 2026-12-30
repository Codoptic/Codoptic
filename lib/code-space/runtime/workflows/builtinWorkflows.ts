/**
 * The three ready workflows, built in. They are listed with the person's own and a project's; a file of the same name in
 * either place wins. They are written here, not read from a folder, so they ship with the app.
 */

export const BUILTIN_WORKFLOWS: Record<string, string> = {
  'review-change': `---
name: review-change
description: Review a change from several angles, then check each finding
inputs: change
---

## angles
- check: list
Look at {{input.change}}. Name the angles worth a separate review, such as correctness, security, tests and performance. Reply with a JSON list of short angle names.

## review
- needs: angles
- each: angles
Review {{input.change}} for {{item}} problems only. Give each finding its file, its line and one sentence on the fix. Say "no findings" when there are none.

## check-findings
- needs: review
- check: review: every finding names a real file and line, and the fix follows from the code shown
Read each finding in {{result.review}}. Confirm it against the code, and drop any finding that does not hold.

## report
- needs: check-findings
Write a short review from {{result.check-findings}}: the findings that held, most serious first, with file and line.
`,
  'change-many-files': `---
name: change-many-files
description: Make the same change across many files, one file at a time, and check each one
inputs: change, scope
---

## find-files
- check: list
Find the files under {{input.scope}} that need this change: {{input.change}}. Reply with a JSON list of their paths, one per file, and nothing else.

## edit-file
- needs: find-files
- each: find-files
- mode: write
- check: review: the file {{item}} has the change and nothing else was edited
Make this change in {{item}} only: {{input.change}}. Change nothing else in the file, and do not touch any other file.

## summary
- needs: edit-file
Summarise the change from {{result.edit-file}}: how many files changed, and any file that could not be changed, with the reason.
`,
  'research-question': `---
name: research-question
description: Research a question in the code and write it up with evidence
inputs: question
---

## gather
Read the code that answers {{input.question}}. Note each relevant file with its line, and what it does. Do not change any file.

## write-up
- needs: gather
Answer {{input.question}} in a short write-up using only {{result.gather}}. Mark anything you could not confirm as unknown.

## check-claims
- needs: write-up, gather
- check: review: every claim in the write-up is backed by a file and line named in the gathered notes
Check each claim in {{result.write-up}} against {{result.gather}}. Drop or mark any claim that the notes do not back.
`,
};
