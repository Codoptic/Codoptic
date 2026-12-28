# Alerts

Codoptic can tell you when a run needs an answer, finishes or fails, or is stuck because the model has not answered for five minutes. Choose how on the Settings page.

| Way | What it shows | Notes |
|---|---|---|
| This Mac | Project and task name | From the open Codoptic tab when the browser allows it, otherwise from macOS. |
| Email | Project, task, and exactly what a request would do | Anything that looks like a secret is removed. |
| ntfy | Only that a run finished, is stuck or needs you | Messages pass through the ntfy server you choose. |

Email and ntfy wait 60 seconds by default, so an answer given at the desk sends nothing.

**Send alerts to** takes one address or up to ten, separated by commas. Every alert goes to all of them. If the mail server takes the message for some and refuses others, the test result and **Recently sent** name the refused ones.

## Answering by email

Reply with one word: `APPROVE`, `DECLINE` or `STOP`. Any other reply declines the waiting request and is passed to the run as an instruction. A reply that starts with one of those words and says more under it changes nothing, and you are asked again.

- Each email carries a one-time code for one request of one run. It works once, within 24 hours.
- Any address in the list may answer. The receiving mail server must confirm the reply came from it (DMARC). A `From` line alone is not enough.
- An approval by email lets the action run once. It can approve anything, including critical commands, so anyone who can use your mailbox could too.
- A run that paused on a question has ended, so it is answered in Codoptic, not by email.
- Codoptic signs in to the mailbox only while an email waits for an answer, and opens only messages that carry its own codes.
- A forwarded alert (subject starting `Fwd:` or `FW:`) is never an answer, even with a word written above it. Reply instead.

## Mailbox

Alerts are sent from the first of these that is set:

1. A different mailbox entered on the Settings page.
2. Codoptic's own Gmail box in `.env.local`, `TIC_EMAIL_ADDRESS` with `TIC_EMAIL_APP_PASSWORD` (a Google app password). Tic reads the same box and leaves replies to alerts alone, including replies to alerts that ask nothing. It knows them by the code in the subject or by the alert's Message-ID. To ask Tic about an alert, forward it and write your question above it. Tic reads what you wrote, not the forwarded text.
3. Any other mail server, in `.env.local`:

```
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_USER=
SMTP_PASSWORD=
IMAP_HOST=   # optional: worked out from SMTP_HOST
IMAP_PORT=   # optional: 993
```

Choices and secrets are kept in `~/.codoptic/alerts`, readable only by you.
