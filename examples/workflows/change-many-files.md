---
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
