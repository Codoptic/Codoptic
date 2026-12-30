---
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
