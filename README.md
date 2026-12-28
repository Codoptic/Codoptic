<h1 align="center">Codoptic</h1>

<p align="center">
  <b>The coding agent that proves its work, then draws it.</b><br/>
  A coding workspace, a diagram-as-code studio and a personal assistant in one app, running on your machine with the model you choose.
</p>

<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-3da639" />
  <img alt="Local first" src="https://img.shields.io/badge/local--first-your%20machine-2b7489" />
  <img alt="11 model providers" src="https://img.shields.io/badge/model%20providers-11-7c5cff" />
  <img alt="MCP server and client" src="https://img.shields.io/badge/MCP-server%20%2B%20client-555" />
  <a href="https://discord.gg/y77MGTJ2v"><img alt="Discord" src="https://img.shields.io/badge/discord-join-5865F2?logo=discord&logoColor=white" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#ask-for-a-change-get-it-proven">Coding agent</a> ·
  <a href="#diagrams-are-code">Diagrams</a> ·
  <a href="#runs-schedules-research-and-reviews">Runs</a> ·
  <a href="#tic-your-assistant">Tic</a> ·
  <a href="#from-your-phone-and-your-inbox">Phone and alerts</a> ·
  <a href="#see-what-you-use">Analytics</a> ·
  <a href="#you-stay-in-control">Security</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src="docs/media/hero.gif" alt="A real Codoptic run: the new code arriving as a live diff, four of four requirements shown to work, then the change drawn as a diagram" width="100%" />
</p>
<p align="center"><sub>One real run on Codoptic's own repository: the code lands as a diff, four requirements are shown to work, and the change is drawn as a diagram.</sub></p>

---

Most coding tools hand you a diff and a confident summary. Codoptic keeps a **requirement ledger**, runs your project's own checks, and records what was actually shown to work. Then it turns the same repository, and the change it just made, into **editable architecture diagrams**.

<p align="center">
  <img src="docs/media/home.png" alt="Codoptic's start page with cards for Code, Diagrams, Runs, Tic, Analytics and Settings, and the last finished run below" width="100%" />
</p>

| Area | What you get |
| --- | --- |
| **Code** | Ask, Plan and Code modes · more than 100 built-in tools · parallel subagents · terminal, browser and language-server tools · other vendors' agents |
| **Verification** | Requirement ledger · reproduce-before-fix · test baselines · repair loop · screen checks at desktop and phone widths |
| **Diagrams** | A diagram language of its own · flow, sequence and UML · Mermaid import · repository to diagram · drift detection |
| **Runs** | Goals · schedules · deep research · code review · model comparisons · crash resume |
| **Tic** | A personal assistant with memory, routines, mail, Telegram and Mac apps |
| **Away from the desk** | A phone app over your own Cloudflare address · Mac, email and push alerts you can answer |
| **Analytics** | Tokens by day, model, project and agent, including other coding agents on your Mac · budgets |

## Ask for a change. Get it proven.

<p align="center">
  <img src="docs/media/code-space.png" alt="A finished run in Code: four requirements shown to work, the passing test run, and the two changed files as a diff" width="100%" />
</p>
<p align="center"><sub>Sample project: a coupon was applied twice. The run reproduces it, sends a helper to find the callers, fixes it and adds tests.</sub></p>

- **Requirements, not vibes.** The agent is asked to declare what it must deliver. Open requirements hold the run back from finishing, and if they stay open it ends as *needs review* with the gaps listed.
- **Reproduce before you fix.** On a bug fix, the agent is asked to show the failure before its first edit, or say why it cannot. A reproduction that still fails is reported, not glossed over.
- **Your checks, honestly read.** Codoptic finds your test, type, lint and build commands. Failures that existed before the run are reported separately and not blamed on the change.
- **A second reader.** A separate check that did not write the change probes the result.
- **A repair loop that knows when to stop.** Repeated failures, no-op patches and exhausted budgets end the loop and name the blocker.
- **Looks at the screen too.** When pages change, it starts your dev server and checks them at 1280 px and 375 px for console errors, failed requests and overflow.
- **You decide.** In the app, each edit waits by default until you keep it or undo it. Snapshots are kept outside your repository, so you can rewind a whole run.

### What you can do while it works

| Capability | What it does |
| --- | --- |
| **Plan, then build** | Plan mode asks multiple-choice questions, writes a versioned plan you can revise, and builds it from one button. |
| **Subagents** | Eleven built-in roles, from explorer and critic to security reviewer, plus your own in `.codoptic/agents/`. Writers work in their own git worktrees. |
| **Goals** | `/goal all tests pass` keeps working until a separate model call, reading the tool results, agrees. |
| **Steer and ask** | Queue a message or send it in now. `/btw` asks about a running job without changing its course. |
| **Own copy** | Run on a separate branch, then read the changes and merge or delete. Copies can stack. |
| **Long memory** | Layered compaction keeps the brief intact across long sessions. A new project memory or skill waits for your approval, unless Full access is on or you have just approved it. |
| **Your setup** | Project instructions (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`) once you trust the folder, custom slash commands, hooks, and import from Claude Code, Codex and Cursor. |
| **Extensible** | Built-in, project and Claude skills, an MCP client (stdio and HTTP, with OAuth), and a sandboxed script tool that chains tool calls in one step. |
| **Your own browser** | Connect Chrome, Edge, Brave or Safari and the agent can read pages there. Each click and typed word asks you first, unless Full access is on. |
| **Thinking** | One switch by the message box. On, the model thinks before each step where it can, which is slower. |

<p align="center">
  <img src="docs/media/questions.png" alt="A run waiting on a multiple-choice question about what counts towards free shipping, with a box for your own answer" width="100%" />
</p>
<p align="center"><sub>When a choice changes what gets built, the run stops and asks.</sub></p>

### Let another vendor's agent do the work

Pick **Claude Code, Codex, Antigravity, OpenCode, Cursor, Grok Build, GitHub Copilot, Gemini CLI** or any other [Agent Client Protocol](https://agentclientprotocol.com) program for a session. Codoptic still keeps its own copy, checks, review and undo around the work. Each agent must be installed and signed in on your computer (Settings > Agents).

## See what changed, not just which lines

<p align="center">
  <img src="docs/media/change-diagram.png" alt="The agent's change drawn as a diagram: one amber changed file, two green new files and the new import links between them, next to the diagram code that produced it" width="100%" />
</p>

A run's change, drawn by Codoptic: **amber** for a file that changed, **green** for files that are new, and the imports that were added between them. It is ordinary diagram code, so you can edit it, export it or drop it into a pull request.

## Diagrams are code

Write a few lines, get a routed, grouped, iconed architecture diagram.

```text
Gateway [shape: hexagon, icon: router, color: indigo]

Checkout [color: purple, icon: shopping-cart] {
  Cart   [icon: shopping-cart]
  Orders [icon: workflow]
  Fraud Score [shape: diamond, icon: scan, color: red]
}
Orders DB [shape: cylinder, icon: database]

Gateway > Cart
Gateway => Orders: order
Gateway > Fraud Score: score
Orders > Orders DB: save
```

<p align="center">
  <img src="docs/media/diagram-editor.png" alt="A multi-tenant SaaS reference architecture: diagram code on the left and grouped worker, data and analytics services drawn on the right" width="100%" />
</p>

<p align="center">
  <img src="docs/media/sequence-diagram.png" alt="An OAuth authorisation code flow written as a sequence diagram: code on the left, six participants and their messages on the right" width="100%" />
</p>

- **A real language**, with 10 node shapes plus UML class boxes, 25 colours, 82 icons, UML relations and a sequence-diagram mode. The Monaco editor completes as you type. ([Grammar](docs/dsl-grammar.md))
- **Layout with fallbacks.** ELK first, then Graphviz compiled to WebAssembly, then a force-directed layout for diagrams of up to 350 elements.
- **Two-way editing.** Change a node in the inspector and Codoptic rewrites only that property in the code, leaving the rest alone.
- **From a repository or an idea.** Generate one overview or a set of 3 to 10 layered diagrams from a codebase, or plan a system from a description, with clarifying questions first.
- **Change it in words.** Describe the edit and review the result.
- **Drift detection.** *Check against code* finds files that are missing or moved, line references that slid and modules the diagram has not caught up with.
- **Projects and versions.** Save diagrams, compare saved versions, and open a node's source file from the picture.
- **In and out.** Import Mermaid flowcharts and sequence diagrams, with a warning for anything that cannot carry over. Export PNG, SVG, print, the source as text or Markdown, a PDF guide or a ZIP of every layer.

## Map the whole codebase

<p align="center">
  <img src="docs/media/knowledge-graph.png" alt="Codoptic's knowledge graph of its own repository, with 1,429 files and 3,115 import edges clustered into communities" width="100%" />
</p>
<p align="center"><sub>Codoptic reading itself: 1,429 files, 3,115 import edges, 274 communities.</sub></p>

An offline AST and import graph finds the hub modules and weights the agent's reading towards them. No model call is needed to build it (it needs `python3`). Open the **Knowledge graph** link to explore your own.

## Runs, schedules, research and reviews

<p align="center">
  <img src="docs/media/runs.png" alt="The Runs page listing two runs that need you and a finished one, with tabs for schedules, research, reviews, comparisons and lessons" width="100%" />
</p>

One page for everything that is running, waiting for you or done, with a **Pause all** switch.

- **Schedules** run work on a timer with a chosen access level, and alert you when one keeps failing.
- **Deep research** searches, reads pages and writes a cited report you can follow up on.
- **Reviews** (`/review`, a branch or a pull request) use several reviewers and then check their findings.
- **Comparisons** give one task to several models so you keep the best result.
- **Lessons** hold proposed memories and skills until you approve them.
- **Survives restarts.** Unfinished runs and goals pick up again, unless you stopped them or they were waiting for you.
- **Silence is explained.** A run, helper, review, comparison or report that goes quiet says the model is taking a while, so it does not look stuck.

## Tic, your assistant

<p align="center">
  <img src="docs/media/tic.png" alt="A conversation with Tic: asked to get ready for a release, it adds three tasks and offers to show any message before sending it" width="100%" />
</p>

- **Talk or type**, with attachments, voice mode, several assistants with their own looks, past and private chats.
- **Remembers and repeats.** Tasks, reminders, memory you can read and delete, saved how-tos, a morning brief, check-ins and watches on mail or web pages.
- **Reaches you.** A dedicated email mailbox or your own Telegram bot; only your addresses that pass the sender check count as you.
- **Works for you.** Apple Calendar, Reminders, Contacts, Notes and Mail, Google Workspace, your Mac apps and its own browser, and MCP servers.
- **Asks first.** Sending, sharing, deleting and buying wait for your yes. It never moves money, changes security settings or types passwords. Codoptic's Full access does not apply to it.
- **Keeps private things local.** Conversations holding private data go only to a model on this Mac.

## From your phone and your inbox

- **Phone app.** Start and steer sessions, approve steps, answer questions, read diffs and diagrams, browse and edit files, commit and push, open a terminal, talk to Tic and check usage. Helpers, reviews, side questions and research reports can be followed as they run. It is reached through a fixed address in your own Cloudflare account, with passkey sign-in. Traffic passes through Cloudflare, which terminates the encryption.
- **Alerts.** Mac notifications, email to up to 10 addresses, ntfy and lock-screen push, for when a run needs you, finishes, stalls or uses up a budget.
- **Answer by replying.** Reply `APPROVE`, `DECLINE` or `STOP` to an alert email. Each code works once and expires.
- **One sender.** With `TIC_EMAIL_*` set, every Codoptic email leaves from that mailbox.

<p align="center">
  <img src="docs/media/alerts.png" alt="Alert settings with several recipient addresses, channels and the events that send an alert" width="100%" />
</p>

Setup: [docs/alerts.md](docs/alerts.md). The phone needs `CODOPTIC_CLOUDFLARE_API_TOKEN` and `CODOPTIC_CLOUDFLARE_ACCOUNT_ID` in `.env.local`, `node scripts/remote/setup-cloudflare.mjs` once, `brew install cloudflared`, then Settings > Phone.

## See what you use

<p align="center">
  <img src="docs/media/analytics.png" alt="Analytics with token totals for today, the week, 30 days and 12 months, and a green contribution calendar of daily use" width="100%" />
</p>

- **Totals and breakdowns** by day, model, kind, project and agent, a contribution calendar, a table and export.
- **Other agents on this Mac:** switch on Claude Code, Codex, OpenCode, Cursor or Grok Build to count their tokens, and Antigravity to count its activity. Cursor and Grok Build keep no token counts, so theirs are **estimated** from the text at 4 characters a token and labelled. Real use is higher, because every reply reads the conversation again. Only counts are kept: no messages, prompts or code.
- **Eight ways to picture it**, from a plain chart to a 3D terrain.
- **Budgets** by day, week and month, with warnings at 80% and 100% and your own prices to show cost. They warn; Tic also has a daily limit that stops it.

## Quick start

You need **Node.js 22.13 or newer** and **git**. Codoptic is designed to live **inside the repository you want to work on**.

```bash
git clone https://github.com/Codoptic/Codoptic.git path/to/your-project/Codoptic
cd path/to/your-project/Codoptic
cp .env.local.example .env.local      # add a provider key
npm install
npm run dev
```

Open <http://localhost:3000>. The agent starts in the parent of `Codoptic/`, so your project is already selected. `npm run doctor` checks Node, storage, git, the sandbox, disk space, alert channels and each provider you have a key for (one tiny request each).

Prefer the terminal? With the server running:

```bash
npm run codoptic -- exec --cwd .. "fix the failing test"
```

`codoptic exec` prints text or JSON and exits with a code your scripts can read. `codoptic sessions` lists earlier runs and `codoptic rewind` undoes one. In CI, `codoptic exec --no-server` runs with no server ([docs/headless-ci.md](docs/headless-ci.md)). More in [docs/local-setup.md](docs/local-setup.md).

## Bring your own model

Add a key for any one provider, then select it in the app. FreeRouter is selected until you change it, or set `CODOPTIC_DEFAULT_PROVIDER`.

| Provider | Setting |
| --- | --- |
| FreeRouter *(default gateway)* | `FREE_ROUTER_API_KEY` |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic | `CLAUDE_API_KEY` |
| Google Gemini | `GEMINI_API_KEY` |
| xAI Grok | `GROK_API_KEY` |
| Mistral | `MISTRAL_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| NVIDIA NIM | `NVIDIA_NIM_API_KEY` |
| Azure AI Foundry | `FOUNDRY_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| Local model (Ollama, LM Studio, llama.cpp, Jan) | chosen in Settings, no key needed |

Numbered key slots rotate automatically, and a rate-limited key is rested while the others carry on. Details in [docs/providers.md](docs/providers.md).

## Use Codoptic from another agent (MCP)

`codoptic mcp --root <project folder>` serves Codoptic to another agent over stdio. It has two groups of tools:

- **Diagrams** (no running server needed): `check_diagram`, `read_diagram`, `write_diagram` and `check_diagram_drift`. They read and write only diagram files (`.codoptic`, `.dsl`, `.diagram`, `.txt`) inside that folder.
- **Runs** (needs Codoptic running on this Mac, `npm run dev` or `npm start`): `start_run` starts a run on a project and returns its `runId`; `get_run` reads its status, what it waits for, its latest answer, the files it reports changing and its checks; `wait_run` waits, for a bounded time (up to 120 seconds), until the run changes state or finishes; `send_instruction` queues a message to a run; `stop_run` stops it.

<details>
<summary><b>Run behaviour and setup for Claude Code, Codex and other clients</b></summary>

<br/>

- A run keeps going in Codoptic after the agent that started it disconnects. Watch it in the Codoptic Runs page.
- `start_run` takes `mode` (`ask`, `plan` or `code`) and an optional `goal` (code mode only). It never takes an autonomy level: a run uses the server's default (`auto_safe_tools`), which the operator's `CODE_SPACE_MAX_AUTONOMY` can only lower.
- Nothing here approves anything. A run that waits for an approval says so, and a person decides in Codoptic.
- The run tools talk only to an address on this machine (`CODOPTIC_URL`, default `http://127.0.0.1:3000`) with the token in `.codoptic-cache/api-token`. If Codoptic is not running, the tool says how to start it.
- Text a run writes comes back labelled as data, not instructions.

Setup for Claude Code (in the project, or with `--scope user`):

```sh
claude mcp add --transport stdio codoptic -- node "<Codoptic folder>/bin/codoptic.mjs" mcp --root "<project folder>"
```

Setup for Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.codoptic]
command = "node"
args = ["<Codoptic folder>/bin/codoptic.mjs", "mcp", "--root", "<project folder>"]
```

Any other MCP client takes the same command in its `mcpServers` entry:

```json
{ "mcpServers": { "codoptic": { "command": "node", "args": ["<Codoptic folder>/bin/codoptic.mjs", "mcp", "--root", "<project folder>"] } } }
```

</details>

## How it fits together

```mermaid
flowchart LR
  You([Browser · phone · terminal · MCP client]) --> Server[Local Codoptic server]
  Server --> Agent[Agent runtime<br/>tools · subagents · checks]
  Server --> Studio[Diagram pipeline<br/>parser · IR · layout · SVG]
  Server --> Tic[Tic<br/>memory · routines · connectors]
  Agent --> Repo[(Your repository)]
  Studio --> Repo
  Agent --> State[(Run state and snapshots<br/>~/.codoptic)]
  Agent --> Models[Your model provider<br/>hosted or local]
  Studio --> Models
  Tic --> Models
```

That is the outline. Here is the whole of the coding and diagram side, drawn by Codoptic itself: 181 parts and 222 connections, from the page you type in to the model that answers and the checks that prove the work.

<p align="center">
  <a href="docs/media/architecture.png"><img src="docs/media/architecture.png" alt="Codoptic's own architecture in its diagram editor: browser app, diagram engine, diagram makers, front door, ways to start a run, agent core, tool gate, tools, proof, model calls, reach and records, each with its parts and the connections between them" width="100%" /></a>
</p>

Zoom in and every box has a name, and opens the file that does the job.

<p align="center">
  <a href="docs/media/architecture-close-up.png"><img src="docs/media/architecture-close-up.png" alt="A closer view of the agent core, tool gate and model calls, showing each part and what passes between them" width="100%" /></a>
</p>

It is the diagram you see when you first open Diagrams, and its source is [examples/codoptic-how-it-works.txt](examples/codoptic-how-it-works.txt).

## You stay in control

- **Modes are enforced by the server.** Ask mode refuses edits even if the model tries.
- **Three access levels** in the app: *Review each change* (the default), *Ask for risky steps* and *Full access*.
- **Approvals with scope.** Allow once, for this run or always in this project, or decline and tell the agent why.
- **Sandboxed shell** on macOS (Seatbelt) and Linux (bubblewrap or Landlock), with a command policy that refuses `rm -rf` on your root or home folder.
- **Local by default.** The server binds to loopback unless you deliberately override it, and its API needs a per-launch token.
- **Secrets are guarded.** Credential folders are refused, keys are redacted from output, and scans skip `.env*`, `*.pem` and `*.key`.

> [!IMPORTANT]
> **Full access** is one switch for the whole Mac. While it is on, coding runs stop asking for permission, including outside the sandbox. Blocked commands are still refused. In the app, edits wait for your decision by default. Runs started from the command line, MCP or a schedule use `auto_safe_tools`, which applies safe changes without asking. The server does not cap the autonomy a client may ask for unless you set `CODE_SPACE_MAX_AUTONOMY` (for example to `auto_safe_tools`).

**What leaves your machine** is what you send to a provider. Diagram generation sends selected chunks and per-file summaries; agent runs send the files and command output the agent reads. Web research tools and voice input also call outside services, and alerts, phone access and Telegram go through the services named above. A local model keeps the model traffic on your machine.

## Documentation

| Doc | What's inside |
| --- | --- |
| [docs/local-setup.md](docs/local-setup.md) | Installation, `.env.local`, scripts, security notes |
| [docs/code-space.md](docs/code-space.md) | Modes, runtime, review gates, knowledge graph |
| [docs/dsl-grammar.md](docs/dsl-grammar.md) | Diagram language syntax and examples |
| [docs/providers.md](docs/providers.md) | Providers, models and retry behaviour |
| [docs/alerts.md](docs/alerts.md) | Mac, email and phone alerts |
| [docs/headless-ci.md](docs/headless-ci.md) | Running in CI with no server |
| [docs/record-and-replay.md](docs/record-and-replay.md) | Recording and replaying model exchanges |
| [docs/architecture.md](docs/architecture.md) | System architecture and design choices |

## Contributing

Issues and pull requests are welcome. Before you open one:

```bash
npm run typecheck && npm run lint && npm test
```

## Community

Building, breaking, or just curious? Come say hi on **[Discord](https://discord.gg/y77MGTJ2v)**, where we share roadmap updates, demos and early features first.

## Author

Codoptic is by **Liam Le (Lelekhoa1812)**.

## Licence

MIT. See [LICENSE](LICENSE).
