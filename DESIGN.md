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
| Editing | `accent-warm` | #ff8064 | #b32d14 |
| Passing, testing | `accent-cool` | #3fd0b8 | #08796a |
| Failure | `danger` | #ff7070 | #ba2418 |
| Caution | `warn` | #e8be5a | #805a00 |
| Text on a fill | `on-accent` | #0c1130 | #ffffff |

Every text colour is at least 4.5:1 on its ground.

## Type
Archivo for the interface, JetBrains Mono for code and paths. Nothing below 13px (`text-xs` is 13px). Diagram text stays Inter, which layout measures against.

## Layout
A side rail on the left (labelled from 1280px, icons below), then the page. Rules separate regions; cards are not nested.

## State
Selection is an accent tint plus accent text. Focus is a 2px accent outline. A colour is never the only sign of a state: each has a word beside it.
