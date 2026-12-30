---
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
