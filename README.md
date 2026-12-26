<h1 align="center">Codoptic</h1>

<p align="center">
  <b>The coding agent that proves its work, then draws it.</b><br/>
  An agentic coding workspace and a diagram-as-code studio in one app, running on your machine with the model you choose.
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
  <a href="#use-codoptic-from-another-agent-mcp">MCP</a> ·
  <a href="#you-stay-in-control">Security</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src="docs/media/hero.gif" alt="A real Codoptic run: the new code arriving as a live diff, four of four requirements shown to work, then the change drawn as a diagram" width="100%" />
</p>
<p align="center"><sub>One real run on Codoptic's own repository: the code lands as a diff, four requirements are shown to work, and the change is drawn as a diagram.</sub></p>

---

Most coding tools hand you a diff and a confident summary. Codoptic keeps a **requirement ledger**, runs your project's own checks, and records what was actually shown to work. Then it turns the same repository, and the change it just made, into **editable architecture diagrams**.

| Area | What you get |
| --- | --- |
| **Agent** | Ask, Plan and Code modes · 80+ built-in tools · parallel subagents · terminal, browser and language-server tools |
| **Verification** | Requirement ledger · reproduce-before-fix · test baselines · repair loop · screen checks at desktop and phone widths |
| **Diagrams** | A diagram language of its own · flow, sequence and UML · Mermaid import · repository to diagram · drift detection |
| **Autonomy** | Goals that run until a separate check passes · schedules · crash resume · alerts you can answer from your phone |

## Ask for a change. Get it proven.

<p align="center">
  <img src="docs/media/agent-run.png" alt="A finished Codoptic run showing four of four requirements shown to work, the summary of changes, and the new source file open beside it" width="100%" />
</p>

The request above was to add a Mermaid exporter to Codoptic. The agent split it into four checkable requirements, wrote the module, wired it into the export dialog, added seven tests, then ran them with the type checker and linter. The tests and type check passed; lint was clean apart from a warning that was there before.

- **Requirements, not vibes.** The agent is asked to declare what it must deliver. Open requirements hold the run back from finishing, and if they stay open it ends as *needs review* with the gaps listed.
- **Reproduce before you fix.** On a bug fix, the agent is asked to show the failure before its first edit, or say why it cannot. A reproduction that still fails is reported, not glossed over.
- **Your checks, honestly read.** Codoptic finds your test, type, lint and build commands. Failures that existed before the run are reported separately and not blamed on the change.
- **A repair loop that knows when to stop.** Repeated failures, no-op patches and exhausted budgets end the loop and name the blocker.
- **Looks at the screen too.** When pages change, it starts your dev server and checks them at 1280 px and 375 px for console errors, failed requests and overflow.
- **You decide.** In the app, each edit waits by default until you keep it or undo it. Snapshots are kept outside your repository, so you can rewind a whole run.

## See what changed, not just which lines

<p align="center">
  <img src="docs/media/change-diagram.png" alt="The agent's change drawn as a diagram: one amber changed file, two green new files and the new import links between them, next to the diagram code that produced it" width="100%" />
</p>

The same run, drawn by Codoptic: **amber** for the file that changed, **green** for the files that are new, and the imports that were added between them. It is ordinary diagram code, so you can edit it, export it or drop it into a pull request.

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
  <img src="docs/media/diagram-editor.png" alt="A payments architecture rendered by Codoptic with grouped customers, checkout, money, state and provider services and labelled connections" width="100%" />
</p>

- **A real language**, with 10 node shapes plus UML class boxes, 25 colours, 82 icons, UML relations and a sequence-diagram mode. The Monaco editor completes as you type. ([Grammar](docs/dsl-grammar.md))
- **Layout with fallbacks.** ELK first, then Graphviz compiled to WebAssembly, then a force-directed layout for diagrams of up to 350 elements.
- **Two-way editing.** Change a node in the inspector and Codoptic rewrites only that property in the code, leaving the rest alone.
- **From a repository or an idea.** Generate one overview or a set of 3 to 10 layered diagrams from a codebase, or plan a system from a description, with clarifying questions first.
- **Drift detection.** *Check against code* finds files that are missing or moved, line references that slid and modules the diagram has not caught up with.
- **In and out.** Import Mermaid flowcharts and sequence diagrams, with a warning for anything that cannot carry over. Export PNG, SVG, print, the source as text or Markdown, a PDF guide or a ZIP of every layer.

## Map the whole codebase

<p align="center">
  <img src="docs/media/knowledge-graph.png" alt="Codoptic's knowledge graph of its own repository, with 1,429 files and 3,115 import edges clustered into communities" width="100%" />
</p>
<p align="center"><sub>Codoptic reading itself: 1,429 files, 3,115 import edges, 274 communities.</sub></p>

An offline AST and import graph finds the hub modules and weights the agent's reading towards them. No model call is needed to build it. Open the **Knowledge graph** link to explore your own.

## Built for long work

| Capability | What it does |
| --- | --- |
| **Plan, then build** | Plan mode asks multiple-choice questions, writes a versioned plan you can revise, and builds it from one button. |
| **Subagents** | Explorers, critics, test writers and verifiers work in parallel. Implementers write inside their own git worktrees. |
| **Thinking** | One switch by the message box. On, the model thinks before each step where it can, which is slower. Every run is thorough either way. |
| **Goals** | `/goal all tests pass` keeps working until a separate model call, reading the tool results, agrees. |
| **Long memory** | Layered context compaction keeps the brief intact across long sessions. Skills the agent writes wait for your approval, and project memories follow the same permission as file edits. |
| **Survives restarts** | Unfinished runs and goals pick up again after a server restart, unless you stopped them or they were waiting for you. |
| **Your own browser** | Connect Chrome, Edge, Brave or Safari and the agent can read pages there. Every click and typed word asks you first, at every autonomy level. |
| **Runs page** | Watch several runs, pause everything, schedule recurring work, compare attempts and review results. |
| **Away from the desk** | Mac, email and phone alerts. Reply by email or phone to approve or decline. Or dictate the request by voice. |
| **Extensible** | Built-in and project skills, an MCP client (stdio and HTTP, with OAuth), and a sandboxed script tool that chains tool calls in one step. |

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

`codoptic exec` prints text or JSON and exits with a code your scripts can read. `codoptic sessions` lists earlier runs and `codoptic rewind` undoes one. More in [docs/local-setup.md](docs/local-setup.md).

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
  You([Browser · terminal · MCP client]) --> Server[Local Codoptic server]
  Server --> Agent[Agent runtime<br/>tools · subagents · checks]
  Server --> Studio[Diagram pipeline<br/>parser · IR · layout · SVG]
  Agent --> Repo[(Your repository)]
  Studio --> Repo
  Agent --> State[(Run state and snapshots<br/>~/.codoptic)]
  Agent --> Models[Your model provider<br/>hosted or local]
  Studio --> Models
```

That is the outline. Here is the whole of it, drawn by Codoptic itself: 181 parts and 222 connections, from the page you type in to the model that answers and the checks that prove the work.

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
- **Approvals with scope.** Allow once, for this run or always in this project, or decline and tell the agent why.
- **Sandboxed shell** on macOS (Seatbelt) and Linux (bubblewrap or Landlock), with a command policy that refuses `rm -rf` on your root or home folder.
- **Local by default.** The server binds to loopback unless you deliberately override it, and its API needs a per-launch token.
- **Secrets are guarded.** Credential folders are refused, keys are redacted from output, and scans skip `.env*`, `*.pem` and `*.key`.

> [!IMPORTANT]
> In the app, edits wait for your decision by default. Runs started from the command line, MCP or a schedule use `auto_safe_tools`, which applies safe changes without asking. The server does not cap the autonomy a client may ask for unless you tell it to. Set `CODE_SPACE_MAX_AUTONOMY` (for example to `auto_safe_tools`) to set that ceiling. The **Full access** profile together with **Keep safe changes** runs without asking, even outside the sandbox.

**What leaves your machine** is what you send to a provider. Diagram generation sends selected chunks and per-file summaries; agent runs send the files and command output the agent reads. Web research tools and voice input also call outside services. A local model keeps the model traffic on your machine.

## Documentation

| Doc | What's inside |
| --- | --- |
| [docs/local-setup.md](docs/local-setup.md) | Installation, `.env.local`, scripts, security notes |
| [docs/code-space.md](docs/code-space.md) | Modes, runtime, review gates, knowledge graph |
| [docs/dsl-grammar.md](docs/dsl-grammar.md) | Diagram language syntax and examples |
| [docs/providers.md](docs/providers.md) | Providers, models and retry behaviour |
| [docs/alerts.md](docs/alerts.md) | Mac, email and phone alerts |
| [docs/architecture.md](docs/architecture.md) | System architecture and design choices |

## Contributing

Issues and pull requests are welcome. Before you open one:

```bash
npm run typecheck && npm run lint && npm test
```

## Community

Building, breaking, or just curious? Come say hi on **[Discord](https://discord.gg/y77MGTJ2v)**, where we share roadmap updates, demos and early features first.

## Licence

MIT. See [LICENSE](LICENSE).
