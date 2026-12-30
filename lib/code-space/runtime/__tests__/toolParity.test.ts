import { describe, expect, it } from 'vitest';
import { ASK_USER_TOOL_SPEC, CODE_MODE_TOOL_SPECS, LOAD_TOOLS_SPEC } from '../tools/specs';
import { createDefaultToolRegistry } from '../toolRegistry';

/**
 * The spec list and the registry must describe the same tools (audit Phase 0). A spec name with no registry entry
 * is denied by ToolExecutor.decide, so it could never run; a registry entry with no spec is a tool the model never
 * sees. The registry-only names below are known and under review; add to this list only with a reason.
 */
// research_web did what web_search, fetch_url and deep_research do, and models chose it over all three. Saved conversations may still call it.
const REGISTRY_ONLY_UNDER_REVIEW = ['research_web', 'validation_strategy', 'risk_assessment', 'propose_patch', 'apply_patch'];
// record_verdict is offered only to the critic subagent (CRITIC_VERDICT_SPEC in subagentRunner.ts), not in the main spec list.
// report_findings and rule_on_findings are offered only to the reviewers and the checker of a code review (codeReview.ts).
const REGISTRY_ONLY_SUBAGENT = ['record_verdict', 'report_findings', 'rule_on_findings'];
// tool_search and write_plan_artifact are offered by their own specs (mcpRuntime.ts, planAgentLoop.ts), not the main list.
const REGISTRY_ONLY_OTHER_SPECS = ['tool_search', 'write_plan_artifact'];
// Old name of image_gen, still accepted by the registry so saved runs keep working (lib/code-space/runtime/imageGenTool.ts).
const REGISTRY_ONLY_LEGACY_ALIASES = ['generate_image'];

describe('tool specs and registry stay in step (audit Phase 0)', () => {
  const specNames = [...CODE_MODE_TOOL_SPECS, ASK_USER_TOOL_SPEC, LOAD_TOOLS_SPEC].map((spec) => spec.name);
  const registry = createDefaultToolRegistry();

  it('every spec name has a registry entry, so none is denied as unregistered', () => {
    expect(specNames.filter((name) => !registry.get(name))).toEqual([]);
  });

  it('every registry entry is offered by a spec, or is a known registry-only name', () => {
    const unexpected = registry.list().map((tool) => tool.name).filter((name) => !specNames.includes(name) && !REGISTRY_ONLY_UNDER_REVIEW.includes(name) && !REGISTRY_ONLY_SUBAGENT.includes(name) && !REGISTRY_ONLY_OTHER_SPECS.includes(name) && !REGISTRY_ONLY_LEGACY_ALIASES.includes(name));
    expect(unexpected).toEqual([]);
  });

  it('no spec name is duplicated', () => {
    expect(new Set(specNames).size).toBe(specNames.length);
  });
});
