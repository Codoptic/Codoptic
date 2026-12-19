import { describe, expect, it } from 'vitest';
import { createDefaultToolRegistry } from '../toolRegistry';
import { CODE_MODE_TOOL_SPECS } from '../tools/specs';

// The registry is where a tool's permission and risk live; the spec is what the model is offered. For a tool in both,
// the registry must not list fewer inputs than the spec offers (audit leftover: search_text had three of ten).
describe('registry and spec agree on a tool\'s inputs', () => {
  it('lists every property the model is offered, for the tools both define', () => {
    const registry = createDefaultToolRegistry();
    const gaps: string[] = [];
    for (const spec of CODE_MODE_TOOL_SPECS) {
      const entry = registry.get(spec.name);
      const specProps = Object.keys((spec.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      const registryProps = Object.keys((entry?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {});
      if (!entry || !registryProps.length) continue;
      const missing = specProps.filter((name) => !registryProps.includes(name));
      if (missing.length) gaps.push(`${spec.name}: ${missing.join(', ')}`);
    }
    expect(gaps).toEqual([]);
  });
});
