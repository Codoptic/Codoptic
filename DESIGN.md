# Codoptic design: "Run line"

A run is shown as one line over time that moves between planning, editing and testing, so where it got stuck or changed model is visible at a glance.

## Colour
Tokens live in `app/globals.css`; components name a role, never a colour.

| Role | Token / class | Dark | Light |
| --- | --- | --- | --- |
| Ground | `ink-950` | #11131c | #ffffff |
| Rail, bars | `ink-900` | #151722 | #f9fafc |
| Panel | `ink-850` | #191c28 | #f4f5f9 |
| Rule | `ink-700` | #2f3446 | #d5d9e4 |
| Muted text | `ink-400` | #a3a9bd | #565b6b |
| Text | `ink-100` | #eceef6 | #12141c |
| Accent, planning | `accent` | #7d95ff | #1f3fe0 |
| Editing | `accent-warm` | #ff9e54 | #a04400 |
| Passing, testing | `accent-cool` | #3fd0b8 | #08796a |
| Failure | `danger` | #ff7070 | #ba2418 |
| Caution | `warn` | #e8be5a | #805a00 |
| Text on a fill | `on-accent` | #0c1130 | #ffffff |

Every text colour is at least 4.5:1 on its ground.

## Type
Archivo for the interface, JetBrains Mono for code and paths. Nothing below 13px (`text-xs` is 13px). Diagram text stays Inter, which layout measures against.

## Layout
Five places: Code, Diagrams, Runs, Analytics, Settings. A 76px rail on the left from 768px, a bar along the bottom edge on a phone. On the phone, Analytics sits under More, so the bottom bar keeps three. Rules separate regions; cards are not nested.

Code Space puts the conversation in the centre, sessions on the left and one work panel (changes, files, terminal) on the right. Side panels close, open and resize. On a phone one of them shows at a time.

## Controls
Shared parts live in `components/ui`; no page draws its own. Checkboxes, radios, selects and disclosure arrows get their look from `app/globals.css`, so none can appear in the browser's own style.

- An action is an `IconButton`: an icon, a colour that says what kind of action it is, and a tooltip of a few words with its shortcut. Tooltips also open on keyboard focus and on press-and-hold.
- An action keeps its words (`Button`) when the words are the decision (Approve, Decline), or when it is the page's one main action.
- Tones: `plain` look or move, `go` start or open, `good` accept or save, `change` edit, `warn` pause or retry, `stop` stop, reject or delete.
- Actions that are rarely used go in a `Menu`. Everything a pointer reveals on hover is also there without one.
- `Dialog` is the only modal: centred on a wide screen, a sheet from the bottom on a phone.
- With a finger, a target is at least 44px.

## State
Selection is an accent tint plus accent text. Focus is a 2px accent outline. A colour is never the only sign of a state: each has a word beside it.
