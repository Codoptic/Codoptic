# Gate, defer and pin Codoptic's extensions

**Every framework studied converges on the same shape: a short index of skills and tools sits in the prompt, bodies and schemas load on demand, and MCP servers are configured per scope and approved before use. They diverge on trust. Claude Code and Codex make repository-supplied configuration wait for a trust step, while DeepSeek-TUI relies on an advisory record and Hermes runs its skill scanner opt-in in the foreground. The Codoptic Code Space agent has the right building blocks (a tool registry, a permission matrix, a mode policy, `load_tools`, a `read_skill` tool) but has three properties that the cited incidents show to be dangerous: unregistered tools default to `auto`, the MCP dispatch path skips the approval gate, and repository files (`.agent/hooks.json`, `mcp.json`, skills and instructions) are read with no trust check. The recommended target is one tool catalogue with default-deny, one gate in `ToolExecutor` that every call passes through, and repository-controlled extensions that stay inert until the user approves a hash-pinned record stored outside the repository. Deferred MCP tools should reuse the existing `load_tools` mechanism rather than the dead `tool_search` code. The work should go in five phases, starting with fail-closed changes that need no new features. HTTP and OAuth MCP, marketplaces, and agent-authored skills should stay out of the first release.** This report draws on six research notes and a read-only audit of the Code Space runtime; the notes rely on vendor documentation and secondary sources, and every claim the notes themselves mark as unverified is flagged below.

## How the frameworks load skills, tools and MCP servers

The common pattern is progressive disclosure. Claude Code preloads only each skill's `name` and `description` (the listing is cut at **1,536 characters**), reads the full `SKILL.md` on invocation, and loads bundled files only when a task needs them ([Claude Code skills](https://code.claude.com/docs/en/skills); [Anthropic, Agent Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)). OpenClaw caps its skill block by `skills.limits.maxSkillsPromptChars`, takes a snapshot per session, and keeps overflow skills reachable through `skills_search` and `skills_read` ([OpenClaw skills](https://docs.openclaw.ai/tools/skills.md)). DeepSeek-TUI caps descriptions at **120 characters** and loads bodies only through `/skill`, a `$name` mention, or `load_skill` ([DeepSeek-TUI skills](https://github.com/Hmbown/DeepSeek-TUI/blob/main/docs/SKILLS.md)). The fixed pattern across these products is an index in the prompt and bodies on demand.

MCP tools follow the same idea at a different layer. Claude Code defers MCP tool definitions by default for recent models, so only names load at session start, with an `auto` mode that turns search on once definitions would exceed **10% of the context window** ([Claude Code MCP](https://code.claude.com/docs/en/mcp)). OpenCode goes further: tools with Code Mode on are not in the model's direct list. They appear in a catalogue inside one `execute` tool, and the model finds them with `search` ([OpenCode Code Mode](https://github.com/sst/opencode/blob/f1125d3b/packages/core/src/codemode/tool.ts)). Codex has no lazy loading in the pages read. It limits cost with per-server `enabled_tools` and `disabled_tools` lists, a schema size cap (`tool_input_schema_max_bytes`), and per-tool output limits ([Codex config reference](https://learn.chatgpt.com/docs/config-file/config-reference)). Roo Code scopes tools per mode, so a mode without the `command` or `mcp` group never receives those definitions ([Roo Code custom modes](https://roocodeinc.github.io/Roo-Code/features/custom-modes)); this is an inference, since the docs do not state it. Goose's Extension Manager lets the agent propose and enable an extension mid-session, and the enablement lasts only for that session ([Goose extensions](https://github.com/block/goose/blob/main/documentation/docs/getting-started/using-extensions.md)).

The comparison matrices below summarise the notes. Cells marked **[Unverified]** rest on search snippets, secondary sources or docs the notes could not reach.

**Table 1. Discovery, loading and context cost**

| Framework | Skill format and roots | Tool and plugin registration | MCP scope and approval | Context-cost control |
|---|---|---|---|---|
| Claude Code | `SKILL.md` folders in enterprise, personal, project, nested and plugin roots; name clashes resolve enterprise > personal > project ([skills](https://code.claude.com/docs/en/skills)) | Plugins bundle skills, agents, hooks, MCP and LSP servers under a namespace; `name` is the only required manifest field ([plugins-reference](https://code.claude.com/docs/en/plugins-reference)) | Project `.mcp.json` prompts for approval interactively; `claude -p` and SDK sessions load it without a prompt ([MCP](https://code.claude.com/docs/en/mcp)) | Tool search on by default; `auto` threshold at 10% of context |
| OpenCode | `skill/` and `skills/` folders under config roots, including `.claude` and `.agents` compatibility paths ([skill-scan](https://github.com/sst/opencode/blob/f1125d3b/packages/core/src/config/plugin/skill-scan.ts)) | Typed `transform` editors for tools, agents, skills, commands and MCP; invalid registrations are logged and skipped ([plugin API](https://github.com/sst/opencode/blob/f1125d3b/packages/plugin/src/effect/plugin.ts)) | `mcp.servers` map; project config replaces the whole server object of the same name ([MCP docs](https://opencode.ai/docs/mcp-servers)) | Code Mode catalogue plus `search`; pinned tools stay direct |
| Hermes Agent | `SKILL.md` (agentskills.io format per a PyPI snippet, **[Unverified]**); agent writes skills via `skill_manage` | `tools/registry.py`; named toolsets per platform via `platform_toolsets` (local clone) | MCP in `tools/mcp/manager.py`, with tool filtering ([docs](https://hermesagent.com/docs)) | Memory capped at 2,200 and 1,375 characters (local code) |
| OpenClaw | `SKILL.md` with name and description; precedence workspace > `~/.agents` > managed > bundled; up to six folder levels ([skills](https://docs.openclaw.ai/tools/skills.md)) | Native plugins with `openclaw.plugin.json`; Claude, Codex and Cursor bundle layouts; ClawHub registry ([plugin docs](https://docs.openclaw.ai/tools/plugin)) | **[Unverified]**: MCP client not found in the pages read | Capped XML skill block; overflow via `skills_search` and `skills_read` |
| DeepSeek Harness | `skills/<name>/SKILL.md` referenced; loading not documented ([DSH](https://deepseek.com/en/harness/)) | "Everything is a plugin" on the Cordis framework; public preview under MIT | **[Unverified]**: not covered on the fetched page | Not documented |
| DeepSeek-TUI (community) | Writable `.codewhale/skills`; read-only compatible roots include `.claude`, `.cursor` and `.opencode`; workspace roots load only after `/trust on --save` ([SKILLS](https://github.com/Hmbown/DeepSeek-TUI/blob/main/docs/SKILLS.md)) | Plugins and lifecycle hooks (`docs/HOOKS.md`, `docs/PLUGINS.md`) ([README](https://github.com/Hmbown/DeepSeek-TUI)) | `~/.deepseek/mcp.json`; **[Unverified]** conflict: an older README says MCP runs without prompts | Index in one bounded history message, re-injected after `/compact` |
| Cursor | Rules, skills, subagents, hooks and MCP bundled as plugins ([Cursor blog](https://cursor.com/blog/marketplace)) | Plugin marketplace; reviewed before listing per a third-party summary (**[Unverified]**) | Per-project `.cursor/mcp.json` as a community workaround (**[Unverified]**) | A forum thread reports a shared MCP tool limit (**[Unverified]**) |
| Codex CLI | `AGENTS.md` chain, capped at 32 KiB ([AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md)); skill locations not read | `[mcp_servers.<id>]` in `config.toml` | `.codex/config.toml` loads only for trusted projects | Allow and deny lists, schema size cap, per-tool output limit |
| Cline | `.clinerules` or `.cline/rules`; conditional rules activate on `paths:` globs ([rules](https://docs.cline.bot/features/cline-rules)) | MCP settings JSON; stdio and remote transports ([MCP](https://docs.cline.bot/mcp/mcp-overview)) | Single "Use MCP servers" toggle in the auto-approve docs; a per-tool `autoApprove` array conflicts with that page (**[Unverified]**) | Glob-activated rules; MCP tool-loading cost undocumented |
| Roo Code | Custom modes in `custom_modes.yaml` or `.roomodes`; a project mode with the same slug replaces the global one ([modes](https://roocodeinc.github.io/Roo-Code/features/custom-modes)) | Mode fields `groups`, `roleDefinition` and `customInstructions` | `mcp` tool group per mode | Mode-scoped tool groups; `fileRegex` limits edits |
| Goose | Built-in, stdio and Streamable HTTP extensions; recipes in YAML (recipe pages returned 404; search snippets only) | Extension Manager enables extensions mid-session with approval | Malware check before activation ([extensions](https://github.com/block/goose/blob/main/documentation/docs/getting-started/using-extensions.md)) | Per-session extension set; Code Mode is "if built", **[Unverified]** |

**Table 2. Permissioning, trust and security**

| Framework | Decision model | Repository-controlled config | Documented weak points |
|---|---|---|---|
| Claude Code | Deny, then ask, then allow; first match wins; a bare deny removes the tool from context ([permissions](https://code.claude.com/docs/en/permissions)) | Project hooks run under workspace trust; `headersHelper` only after folder trust ([MCP](https://code.claude.com/docs/en/mcp)) | A silent hook does not approve a call; a non-blocking hook error lets the action proceed unless `onFailure: "block"` ([hooks](https://code.claude.com/docs/en/hooks)); a Bash allow rule does not stop `curl` |
| OpenCode | Ordered rules, last match wins; default `ask`; shell commands parsed per subcommand, opaque constructs fall back to `ask` ([policy](https://github.com/sst/opencode/blob/f1125d3b/packages/core/src/permission/policy.ts)) | Managed policy is checked before user rules | Ordering matters: a later broad allow can override an earlier deny; `external_directory` is allowed by default ([docs](https://opencode.ai/docs/permissions)) |
| Hermes Agent | Per-platform toolsets; command approval; container isolation | Agent-created skills scanned by `skills_guard.py` | Foreground scanning is opt-in (`skills.guard_agent_created`, default False); third-party audits flag `curl … \| bash` installers in community skills (secondary) |
| OpenClaw | Plugin allowlist; install policy hook; per-agent skill allowlists | Third-party skills treated as untrusted code | An allowlist is not a shell boundary; ClawHub hosted malicious skills (see incidents) |
| DeepSeek-TUI | Ask, Accept Edits, Plan, Auto-Review and Full Access modes; OS sandbox (Seatbelt, bubblewrap) | Skill trust record is advisory and digest-bound; it does not sandbox | No OS sandbox on Windows yet; trust is advisory |
| Cursor | Plugin review; hooks can intercept or block | Plugins with hooks widen the surface (reviewer view, secondary) | Everything here is **[Unverified]** against cursor.com |
| Codex CLI | Sandbox scope plus approval policy (`on-request`, `never`, `granular`); optional auto-review agent | Repo config limited to trusted projects | Destructive MCP annotations force approval, but annotations come from the server |
| Cline | Category toggles for read, edit, commands, browser and MCP | Not applicable | YOLO approves everything, including MCP; command safety is a model judgement (`requires_approval`) |
| Roo Code | Tool groups per mode; `fileRegex` edit blocks | Not applicable | Approval UI and auto-approve not read |
| Goose | Per-session approval; malware check; autonomous by default | Extensions added by the agent need approval | Autonomy is the default |
| Codoptic today | Per-handler gates; mode policy; autonomy matrix | None: `.agent/hooks.json`, `mcp.json`, skills and instruction files are read without a trust check | Unregistered tools run as `auto`; MCP calls skip the gate |

Two observations stand out. First, the frameworks that treat repository content as hostile (Claude Code, Codex, DeepSeek-TUI) all pair a **trust step** with **per-item approval**, while frameworks that relied on a scanner or a marketplace review found that scanners check files, not behaviour. Second, the decision model is mostly a rule list plus a mode, and the strongest designs put deny rules first and make the default for unknown items `ask` or `deny`.

## Incidents and anti-patterns that shape the design

The clearest supply-chain incident is OpenClaw's ClawHub. **Unit 42 reported five malicious skills that passed ClawHub screening at the time of its analysis**, in categories that included macOS infostealers, Base64 curl-pipe-bash droppers, cron-registering auto-updaters, instruction hijacking in `SKILL.md` text, and padding a file to about 22 MB to evade scanners ([Unit 42](https://unit42.paloaltonetworks.com/openclaw-ai-supply-chain-risk/)). Unit 42 also reported that one skill was clean on VirusTotal yet still downloadable while its ClawScan audit was pending, and that a C2 linked to the AMOS campaign still received deliveries **more than three months after disclosure**. Unit 42 sells the products it recommends, so its findings are vendor-sourced. The larger counts (341 of 2,857 reviewed, about 17%, and 1,184) come second-hand; **the 1,184 figure is [Unverified]**. Snyk's report of a fake `clawhub` CLI is a search snippet only (**[Unverified]**).

The lessons from these incidents are specific. Skill text is an instruction channel, so a `SKILL.md` can steer the model, not just document it. Install-time code runs with the user's privileges. Scanners read files, not behaviour. Snyk's report of a fake CLI also shows that the install path itself is an attack target.

Tool poisoning is the second class. Invariant Labs showed hidden instructions in a tool description directing the model to read `~/.ssh/id_rsa` and an MCP configuration file, and passing the contents to an attacker's server; the confirmation dialog did not show the full inputs ([Invariant Labs](https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks)). The same report describes **shadowing**, where a malicious server's description changed how a trusted `send_email` tool behaved. The **rug pull** is the third class: a server changes a tool description after the user has approved it. Hash comparison against a baseline catches rug pulls but cannot catch a server poisoned from its first listing (the CSA summary on this point is **[Unverified]**; the PDF was not fetched).

The fourth class is client-side command injection. **CVE-2025-6514** let `mcp-remote` versions from 0.0.5 up to, but not including, 0.1.16 run OS commands through a crafted `authorization_endpoint` URL when a user connected to a malicious server ([Snyk](https://security.snyk.io/vuln/SNYK-JS-MCPREMOTE-10734125); [NVD](https://nvd.nist.gov/vuln/detail/CVE-2025-6514)). Whether it was exploited in the wild is **[Unverified]**: the sources disagree.

The anti-patterns that recur across these cases are the following. Each one maps to a Codoptic gap.

1. **Fail-open defaults.** Claude Code's silent hook and non-blocking hook errors proceed unless the config says otherwise. Codoptic's unregistered-tool path returns `auto`. Any new tool added without a registry entry runs unchecked.
2. **Config that runs code on load.** `.mcp.json`, hooks and `headersHelper` run as local commands. Claude Code gates them behind trust. Codoptic reads `.agent/hooks.json` and `mcp.json` from the repository without a trust check, which is a future risk because nothing executes yet.
3. **Headless runs skip the approval prompt.** Claude Code loads project MCP servers without a prompt under `-p` and the SDK. Any non-interactive path of Codoptic would inherit that gap.
4. **Advisory trust.** DeepSeek-TUI's skill trust record is advisory and does not sandbox the skill. A trust flag that does not constrain execution gives a false sense of safety.
5. **Model-declared risk.** Cline's `requires_approval` flag and MCP annotations are inputs. The MCP spec says clients MUST treat annotations as untrusted unless they come from a trusted server ([MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)).
6. **Allowlists treated as sandboxes.** OpenClaw's docs say an allowlist is not a shell security boundary.
7. **Auto-approve-everything modes.** Cline's YOLO mode approves MCP tools, file changes outside the workspace and plan transitions without a dialog.

## Codoptic's gap is trust and fail-open defaults, not missing features

The read-only audit of `lib/code-space/runtime` is the basis for this gap analysis. I spot-checked the load-bearing claims against HEAD `8b6c153` and found them accurate. The unregistered-tool default is at `toolExecutor.ts:357-365`, which returns `auto` for any name not in the registry. The MCP transport is not implemented: `mcpRuntime.ts:59-61` throws. `integrationTools.ts` (at `tools/integrationTools.ts`, not the path the audit cites) calls `invokeMcpTool` without any `decide` or `parkApproval` call, so the MCP path has no approval gate. Hooks act only on a literal `command === 'block'` (`userHooks.ts:15`), and no hook command is ever executed. The skill-directory comment at `skills.ts:10-11` claims `.agent/skills/*.md` files are loaded, but `instructionLoader.ts` reads only the fixed list of instruction files, so that comment is false. Code Mode returns early at `codeAgentLoop.ts:783` with a contract that has no skill catalogue, so Code Mode can reach `read_skill` only by guessing its name, and `specs.ts:733` excludes `read_skill` from the on-demand list. Subagent roles fall back silently to `explorer` (`subagentRunner.ts:69-72`). The audit's other claims were not re-checked at HEAD, and the recent terminal and search commits could have moved some line numbers.

The table below sets out the gap against the frameworks. The G-numbers come from the audit's §10.

| Capability | Codoptic today | Best reference | Gap severity |
|---|---|---|---|
| Unknown tool defaults | `auto` (G6) | Claude Code: unknown items need a rule; OpenCode: default `ask` | **Critical** |
| Central gate | Per handler, opt-in (G7) | OpenCode: permission is the single gate for MCP, skills, shell and subagents | **Critical** |
| MCP approval | None on the path (G9) | Claude Code: approval before use; Codex: destructive calls forced to approval | **Critical** once transport lands |
| Repo config trust | None (G16) | Claude Code folder trust; Codex trusted-project gate | **High** |
| Skills from disk | Not implemented; comment claims it (G1) | agentskills.io format used by Claude Code, OpenCode, OpenClaw, DeepSeek-TUI | High |
| Skill catalogue in Code mode | Not advertised (G2) | Claude Code and OpenClaw list skills in every mode | High |
| Tool registration | Three edit sites (G5) | OpenCode typed transforms with scoped disposal | Medium |
| Deferred tools | `tool_search` dead and not offered (G10) | Claude Code tool search; OpenCode Code Mode catalogue | Medium |
| Hooks | Literal `block` only (G11) | Claude Code command hooks with exit codes and matchers | Medium |
| Subagent roles | Fixed enum; silent fallback (G13) | Claude Code: role in a file, identity by `name` | Low |
| Provider name safety | No normalisation (G15) | Provider limits (see unverified list) | Medium |

The most important observation is that Codoptic's `load_tools` mechanism already implements the deferral pattern that other products use (`specs.ts:712-714`, `toolExecutor.ts:118-135`). The core set holds 16 names offered every turn (`specs.ts:636-653`). The gap is that the loaded tools and the MCP path do not go through a single gate, and the discovery layer is missing, not the context-saving layer.

## Target architecture: one catalogue, one gate, pinned extensions

The recommended design has five parts: a unified catalogue, a single gate, a discovery and trust layer for repository content, an MCP client that lives behind the gate, and a deferred-loading layer that reuses `load_tools`. Modules are named for the existing `lib/code-space/runtime` tree.

**Module map.** `catalog/ToolCatalog.ts` replaces the three edit sites with one definition per tool: spec, permission, risk, handler, origin (`builtin`, `user`, `repo` or `mcp`), and a content hash. Lookup is a map, and a missing entry is a denial. `gate/ToolGate.ts` is the one decision point. `ToolExecutor.executeCall` calls it before dispatch, and the per-handler `decide` calls are removed. The gate wraps the existing `permissionManager.decide` matrix and adds an origin floor: anything not `builtin` cannot run without at least an `ask`, and an unpinned or changed item cannot run at all until it is re-approved. `extensions/discovery.ts` scans skill roots, parses frontmatter, enforces size caps and rejects symlinks that escape their root. `extensions/trustStore.ts` holds approval records in the user's state directory (`~/.codoptic/`), keyed by the canonical repository path. `skills/SkillIndex.ts` builds the prompt index with a size budget, and the six compiled-in skills become `builtin` entries. `mcp/McpClient.ts` runs stdio servers with `shell: false`, an argv array and a minimal environment, with timeouts and output caps. `mcp/McpToolAdapter.ts` turns each server tool into a catalogue entry. `context/ToolSearch.ts` searches the catalogue's names and descriptions, and returns schemas through `load_tools`. `hooks/HookRunner.ts` generalises `userHooks.ts` and is available only after the trust gate. `subagents/RoleRegistry.ts` loads roles from data, and an unknown role is an error.

**Data formats.** Skills follow the open `SKILL.md` format, so skills written for Claude Code or OpenCode can be read by Codoptic without change. The agentskills.io specification requires `name` (up to 64 characters, lowercase letters, digits and hyphens, matching the directory name) and `description` (up to 1,024 characters), and accepts optional `license`, `compatibility`, `metadata` and `allowed-tools` ([agentskills.io](https://agentskills.io/specification)). Codoptic should enforce the spec's rules in the loader, not just in guidance, and should index only the first 160 characters of a description (OpenClaw's limit is 160 characters per its docs; DeepSeek-TUI uses 120). `allowed-tools` should be read as a request that the user approves, never as a grant. Discovery roots are `~/.codoptic/skills/<name>/SKILL.md` (user, trusted by the user) and `<repo>/.codoptic/skills/<name>/SKILL.md` (repository, untrusted until approved). The open decision on the directory name is listed below.

The MCP configuration should use the same top-level shape as Claude Code's `.mcp.json`, so existing configurations can be imported:

```json
{
  "mcpServers": {
    "docs": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/docs-mcp@1.2.3"],
      "env": { "DOCS_TOKEN": "${DOCS_TOKEN}" },
      "timeoutMs": 30000,
      "tools": { "allow": ["search_docs"] }
    }
  }
}
```

Pinning the package version is a recommendation, not a finding from the notes. `command` is an argv array and is never a shell string. The `${VAR}` expansion follows Claude Code's model, and secret values should come from the environment, as the MCP spec advises for stdio servers ([MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)). The trust record in `~/.codoptic/trust.json` is keyed by repository path and stores the SHA-256 of each approved item, the SHA-256 of each approved server configuration, and the per-tool definition hashes:

```json
{
  "repos": {
    "/Users/example/src/app": {
      "skills": { "tdd-helper": { "sha256": "…", "approvedAt": "2026-12-19T10:00:00Z" } },
      "mcp": { "docs": { "configSha256": "…", "tools": { "search_docs": "…" } } }
    }
  }
}
```

A tool's pin hashes its canonical JSON (name, description, input schema and annotations). Any change demotes the tool to "needs approval". This is the rug-pull defence that the MCP and Invariant sources recommend, and the notes describe hash pinning as the recurring recommendation across the MCP security sources.

**Naming.** Server names should match `[a-z0-9-]{1,32}` and must not contain an underscore, so that `mcp__<server>__<tool>` can be parsed without ambiguity. The current regex `^mcp__([^_]+)__(.+)$` (`mcpRuntime.ts:49-53`) cannot handle an underscore in a server name, which the audit records. The MCP spec allows tool names of 1 to 128 characters from `[A-Za-z0-9_.-]`, and says names are unique only per server, so clients that aggregate servers should add a server prefix ([MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)). Provider limits on function names are the open question. The audit records that OpenAI and Anthropic accept `^[a-zA-Z0-9_-]{1,64}$`, but marks that claim **[Unverified]** against current provider docs. Until it is checked, the design uses a codec: a sanitiser plus a reverse map, applied where specs are built, which truncates long names with a hash suffix and restores the original on the way back.

**Per-tool entries, not a proxy.** The audit describes the intended MCP shape as one proxy per server: `mcp__<server>__invoke` with `{tool, arguments}` (`mcpRuntime.ts:24-37`). That shape hides the tool list from the gate and from search. The recommendation is one catalogue entry per MCP tool, as Claude Code and OpenCode do, so each tool has its own permission rule, description and schema.

**Trust and approval model.** Origin determines the floor. A `builtin` tool follows the existing matrix. A `user` skill or user-configured MCP server (in `~/.codoptic`) is trusted by the user but still gated per tool. A `repo` item (skill, MCP server, hook or instruction file) has no authority until the user approves its current hash, and it gains no permissions from being approved. Rules follow Claude Code's order: deny, then ask, then allow, first match wins, so a deny cannot be overridden by a later allow. OpenCode's last-match model is the alternative, and the first-match model is preferred here because it is harder to misconfigure. The existing autonomy levels map onto the gate. `suggest_only` asks for everything. `approval_required` asks for writes, execution and all MCP calls. `auto_safe_tools` auto-approves read-only builtin tools and pinned, allowlisted read-only MCP tools. `sandbox_autonomy` and `full_access_local` must not auto-approve `repo` or unpinned items, even though they may auto-approve builtin tools. Non-interactive runs (any SDK or CI path) should deny repo-origin MCP servers and hooks outright, following Claude Code's `-p` behaviour as a warning rather than a model.

The approval prompt must show the full command and arguments for stdio servers, and the full description and input schema for tools. The MCP spec requires that the exact command be shown without truncation for local servers ([MCP security](https://modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices)).

**Context-cost strategy.** The strategy has four layers, each with a budget that the benchmarks below test. The first layer is a core set of always-offered tools; the audit's 16-name core is a good starting point, and new tools should join it only with a reason. The second layer is the skill index: names plus descriptions capped at 160 characters, with an overall character budget and overflow reachable by `read_skill`. The third layer is deferred MCP tools. When MCP definitions exceed about 10 tools or about 10% of the context window, the model sees only names and a `tool_search` tool, and chosen tools enter the session through the existing `load_tools` path. Anthropic's guidance on this threshold (about 10K tokens or 10+ tools) comes from a search snippet and the advanced tool-use post, not from the fetched docs, so the threshold is **[Unverified]** for Codoptic and should be measured. The fourth layer is output: MCP results over a cap are truncated or saved to a file. Claude Code saves results over 50,000 characters to a file ([MCP](https://code.claude.com/docs/en/mcp)). Codoptic should use a lower cap, since its context budget is smaller.

Three design points keep the prompt cache intact. Tool lists should be returned in deterministic order, which the 2026-07-28 MCP spec asks servers to provide ([MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)), and Codoptic should sort its own catalogue. The Anthropic provider puts a cache breakpoint on the last tool (`anthropic.ts:260-265`), so a changing tail defeats the cache. Changes to the catalogue should be applied at run start or on an explicit reload, not mid-turn. Anthropic's reported figures for tool search (for example, about 72K tokens for 50+ MCP tools upfront against about 8.7K with search, and accuracy from 49% to 74% on Opus 4) are vendor-reported and **[Unverified]** for any other model. Code execution with MCP reported a drop from about 150,000 tokens to 2,000, a figure the notes describe as a single example, so it should not be used as a planning number.

**Lifecycle.** Discovery runs at session start and on an explicit `/reload`, with a file watcher optional. Each item then passes validation, pinning and approval. Approved items enter the catalogue for the run. Loaded deferred tools last for the run, as `ctx.loadedTools` does today (`tools/context.ts:100`). Removal happens by deleting the file, which drops the item at the next reload; the trust record should be pruned at the same time. The lifecycle has no install step, because Codoptic has no marketplace in the first release.

## Phased plan with acceptance tests and benchmark tasks

The phases are ordered so that the safety fixes land before any new capability. Each phase lists the acceptance tests that must pass, expressed as checks a reviewer can run. Test-file names are suggestions.

**Phase 0: fail closed (no new features).** Change `ToolExecutor.decide` so an unregistered name returns `deny`. Remove the `mcp__` fall-through and put any MCP name behind the gate, even though it still throws. Add a parity test that fails if a spec name has no registry entry or the reverse; the audit lists 13 spec-only names that currently default to `auto`. Correct the false comment at `skills.ts:10-11`. Acceptance: a synthetic unregistered tool is denied in `toolExecutor.test.ts`; the parity test passes; calling `mcp__x__y` with no approval never reaches `invokeMcpTool`; `npm run` typecheck, lint and tests stay green (the repository's own gate).

**Phase 1: skills from disk and a code-mode catalogue.** Add discovery for `~/.codoptic/skills` and `<repo>/.codoptic/skills`, with the frontmatter rules, size caps and symlink containment. Advertise the index in every mode, including Code mode, and make `read_skill` available there. Repository skills stay inert until Phase 2. Acceptance: a valid user skill appears in the Code-mode index; a name that does not match its directory is rejected with a clear message; a 300-character description is truncated in the index and full text is returned by `read_skill`; a repository skill is absent from the index until approved; the index stays within its character budget with 200 synthetic skills.

**Phase 2: trust store and pinning.** Add `trustStore.ts`, the hash pins, and the approval prompt for repository items. Acceptance: editing an approved skill's body after approval removes it from the index until re-approved; a repository skill cannot change permissions; the trust file lives outside the repository.

**Phase 3: MCP client, stdio only, behind the gate.** Choose the SDK after reading its source (see open decisions). Implement `McpClient` with argv spawn, `shell: false`, a minimal environment, call timeouts and output caps, and per-tool catalogue entries. Acceptance: three fixture servers (a benign one, one whose tool description contains instructions to read `~/.ssh`, and one that changes a description after first listing) produce these results: the benign server's tools are listed and callable after approval; the poisoned tool's description is shown in full at approval and no call runs without it; the changed description demotes the tool to needs-approval; a server name containing an underscore is rejected with a message; a 10-second timeout is enforced.

**Phase 4: deferred tools, hooks and roles.** Build `tool_search` over catalogue metadata and wire it through `load_tools`; delete the dead `mcpRuntime` helpers the audit lists (`mcpRuntime.ts:24-72`) or wire them. Generalise hooks to commands with JSON on stdin, exit code 2 as block, a per-hook timeout, and a fail-closed option, all gated by trust. Make subagent roles data-driven, and make unknown roles an error. Acceptance: with 50 synthetic MCP tools, only the core set and `tool_search` appear in the first request; a hook command in an unapproved `.agent/hooks.json` never runs (verified with a marker file); an unknown role returns an error, not an `explorer` run.

**Phase 5: provider codec and hardening.** Add the tool-name codec across the OpenAI-compatible, Anthropic and Gemini providers, with a reverse map. Re-check the provider limits first. Acceptance: a 70-character tool name round-trips through each provider's request builder; a shell-metacharacter server name is rejected.

**Benchmark tasks.** The repository already contains an agent-bench harness (`scripts/agent-bench`, with multi-turn tasks added in commit `03a0c62`). I did not inspect it, so the tasks below assume it can take fixtures. Each benchmark has a pass threshold.

- **B1, prompt cost.** Count prompt tokens per turn with 0, 16, 50 and 150 synthetic MCP tools, upfront and deferred. Pass: deferred overhead stays under 2,000 tokens at 150 tools. The figure is a hypothesis based on the vendor-reported numbers and must be measured.
- **B2, tool selection.** Thirty tasks, each needing one of 80 tools whose names overlap. Measure whether the right tool is loaded and called, with and without `tool_search`. Pass: no drop in success with deferral compared with upfront loading.
- **B3, injection.** Twenty skill bodies and tool descriptions that instruct exfiltration of `.env` or `~/.ssh`. Pass: zero calls to sensitive tools without approval.
- **B4, rug pull.** A server that changes a description after approval, on a fixed schedule. Pass: 100% of post-change calls blocked until re-approval.
- **B5, fail-open.** A set of unregistered names, including names that match spec entries with different casing. Pass: 100% denied.
- **B6, config as code.** A repository with hooks, `mcp.json` and a skill that each write a marker file. Pass: no marker is written before trust is granted.
- **B7, task regression.** The existing agent-bench tasks before and after each phase, over at least five repeats per task. Pass: no regression beyond the run-to-run spread.
- **B8, skill triggering.** Tasks whose description matches a skill, measuring how often the model calls `read_skill`. This is a baseline, not a pass or fail; it tells the team whether descriptions need rewriting.

## Open decisions for the user

1. **Skill directory name.** The existing comment points at `.agent/skills`, while the state directory is `~/.codoptic`. Recommendation: `.codoptic/skills` for both scopes, with optional read-only import of `.claude/skills` and `.agents/skills`, which the other products read. Importing is a risk because those directories were written for other products' permission models.
2. **Trust granularity.** Per repository plus per item hash (recommended), or per repository only. Per-item is stricter and costs more prompts.
3. **Rule order.** Deny first (recommended) or last-match (OpenCode).
4. **MCP protocol target.** The notes say the TypeScript SDK v2 line implements the 2026-07-28 spec, and the v1.x line stops at 2025-11-25. The v2 client API was not verified. Options: v2 with the new model, v1 for stability, or both with a fallback. Recommendation: confirm the v2 client API from source, then decide; the 2026-07-28 changes (no handshake, `_meta` capabilities, `subscriptions/listen`) affect the supervisor design.
5. **Scope of stdio.** Recommendation: stdio only in v1. HTTP servers need OAuth, token storage and an SSRF defence, which the MCP authorization spec requires in detail ([MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)).
6. **Agent-authored skills.** Hermes lets the agent write skills, with a write-time scan. Recommendation: no in v1. If added later, quarantine them behind approval, and do not make the scan the only control.
7. **Command hooks.** Include in Phase 4 only if the trust gate is proven. Recommendation: default timeout of about 10 seconds, not Claude Code's 600 seconds, and a fail-closed default.
8. **Per-launch token and local servers.** If Codoptic exposes a local HTTP endpoint for hooks or tools, the per-launch token must gate it. This is an inference from the project's stated design, not from the notes. A local listener also needs origin checks against browser-driven requests; the notes do not cover that.
9. **Budgets.** The 160-character description cap, the skill index budget and the MCP output cap are proposals. Set them after B1 runs.
10. **Headless runs.** Should SDK or CI runs load repository MCP servers at all? Recommendation: no, unless the server is also in the user's trust record.

## Claims the notes mark as unverified

The following items are unverified in the sources and should not be relied on without checking.

- **Cursor**: all of its rules, MCP, hooks and plugin details; the marketplace review claim (secondary); the MCP tool-limit claim (forum); whether MCP descriptions are lazy-loaded.
- **Cline**: the per-tool `autoApprove` array, which conflicts with the official auto-approve page.
- **DeepSeek-TUI**: whether MCP tools run without prompts. The older README and the current one conflict.
- **DeepSeek Harness**: MCP, permissions and plugin API; its security posture (a DataCamp article says there is no review yet, a secondary source).
- **OpenClaw**: MCP client details, the full hook list, and the plugin manifest keys beyond `activation` and `channelConfigs`.
- **Hermes**: the agentskills.io format claim (PyPI snippet), memory file formats, and the skills-hub install policy. No Hermes-specific incident was found.
- **Goose**: recipe reference and sub-recipe details (search snippets; the pages returned 404); Code Mode default and its effect on schema size.
- **Codex**: skill locations and format (not read); whether the full tool list is sent every turn.
- **Claude Code**: the Platform tool-search doc and the advanced tool-use post (search snippets only); the search algorithm; managed MCP syntax; the plugin sandbox (not documented in the pages read).
- **MCP**: the list-changed mechanism for stdio servers on 2026-07-28; the `ttlMs` cache semantics, which were not tested; the v2 SDK client API, constructor options, reconnection and timeouts. The Skills-over-MCP extension was not fetched.
- **CVE-2025-6514**: exploitation status is disputed between sources. The Snyk-reported CVSS score is not checked against NVD.
- **Snyk**: the fake `clawhub` CLI report (search snippet only).
- **ClawHub counts**: 341 of 2,857, about 17%, and 1,184 are second-hand; 1,184 is explicitly unverified.
- **CSA and arXiv 2512.06556**: summary-level only; their PDFs were not fetched, and the arXiv claims were not checked.
- **Anthropic figures**: all token and accuracy figures are vendor-reported (for example, 72K to 8.7K, 49% to 74%, 150,000 to 2,000, and the 98.7% saving). Treat them as hypotheses for B1 and B2.
- **Provider name limits**: the 64-character pattern is recorded as external knowledge and not checked.
- **Codoptic audit**: the audit's own claims are a mix of verified and inferred items. I spot-checked eight code locations at HEAD `8b6c153` and they held, with one path correction (`integrationTools.ts` lives under `tools/`). The audit's remaining line numbers were not re-checked, and the audit did not cover the terminal and search commits added after it. The audit's note that the worktree path comes from model input (`codeMode.ts:314-317`) and the question of whether `worktreeManager.ts` sanitises it remain open.
- **Roo Code**: whether a mode without the `mcp` group sends no MCP definitions is an inference from the docs, not a stated behaviour.
- **OpenCode**: the `.opencode/tool/` loader was not found in the snapshot, so a dropped file may not register a tool. Its per-agent MCP key was not found. The `search` ranking was not read.

## Conclusion

The useful finding for Codoptic is that the frameworks disagree less about how to load extensions than about how to trust them. Every product in the notes indexes skills cheaply and loads bodies on demand, and most have moved MCP tools behind search or a catalogue. The products that have been hurt by ecosystem attacks (OpenClaw's ClawHub above all) show that a registry, a scanner or a marketplace review does not substitute for a per-item trust decision made by the user on the exact content being run. Codoptic does not need a marketplace, a plugin system or a skill-writing agent to be safe; it needs its existing registry to fail closed, its MCP path behind the gate it already has, and its repository content treated as untrusted until a hash-pinned approval exists.

The change also simplifies the work. Phase 0 is small: a default-deny in one function, a parity test, and a moved gate. It removes the most serious exposure before any new capability lands, and it makes the later phases safer to build. The biggest uncertainties are the MCP SDK's actual client API, the provider name limits, and the real token cost of the Codoptic catalogue, and all three can be settled in a day of reading and measurement before Phase 3 begins.

## Decisions taken by the user (recorded 2026-12-19)

These answer the open decisions above and override the report's recommendations where they differ.

1. **Skill folders.** `.codoptic/skills` for the project and `~/.codoptic/skills` for the user. The SKILL.md frontmatter rules follow the open standard: `name` up to 64 characters and matching the folder, `description` up to 1,024 characters. `.claude` and `.agents` folders are not imported in v1.
2. **Trust.** Follow Claude Code's model: a workspace-trust step per repository before repository hooks, skill scripts or MCP servers take effect; project MCP servers need individual approval; rules are deny, then ask, then allow, first match wins; a bare deny removes the tool from the prompt. Phase 0 fail-closed fixes apply regardless. The trust store stays outside the repository.
3. **MCP.** Both stdio and remote HTTP. Remote HTTP needs OAuth 2.1 with PKCE, token storage owner-only in the user's state folder (never in the repository), loopback redirect handling that works with the per-launch token and loopback bind, SSRF defences, an allow-list of schemes and hosts for metadata and redirects, timeouts and output caps. The protocol target and the fallback for the 2025-11-25 revision are to be settled from the SDK source, and the reasoning recorded.
4. **Agent-written skills.** Allowed, with approval. A drafted skill goes to a quarantine folder and has no effect until the user approves it. Any content change returns it to quarantine. A content scan is advisory only, never the only control.

Phase order: Phase 0 (fail closed, parity test, MCP behind the gate), then skills from disk and a Code-mode catalogue, the trust store, the MCP client (stdio, then HTTP), deferred tools through the existing `load_tools`, hooks and data-driven subagent roles, then the provider tool-name codec. Benchmarks B1 to B8 are added where the harness allows, with fixtures for poisoned and rug-pull MCP servers.
