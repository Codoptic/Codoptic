import { createHash } from 'node:crypto';
import type { ImplementationContract, PlanRequirement } from '@/lib/code-space/core';

const MAX_REQUIREMENTS = 24;

// The request's and plan's own checklist lines, kept as the acceptance criteria the independent reviewer judges the change
// against. Whether a requirement is met is that reviewer's call: this file used to decide it by matching words in the
// requirement against changed file names and command text, and held the run's verdict at needs_review until each matched
// a passing check. A documentation change never runs one (re-bench sys8: a 73 KB spec the fact-check passed was marked
// 'Implementation contract has 2 uncovered requirement(s)').

export function createImplementationContract(prompt: string, planMarkdown = ''): ImplementationContract {
  const now = Date.now();
  const requirements = [
    ...extractRequirementTexts(prompt, 'original_intent'),
    ...extractRequirementTexts(planMarkdown, 'plan'),
  ];
  const deduped = dedupeRequirements(requirements).slice(0, MAX_REQUIREMENTS);
  return {
    id: `contract:${hashText(`${prompt}\n${planMarkdown}`).slice(0, 12)}`,
    sourcePromptHash: hashText(prompt),
    createdAt: now,
    updatedAt: now,
    requirements: deduped.map((item, index) => ({
      id: `req:${index + 1}`,
      text: item.text,
      source: item.source,
      status: 'pending',
      evidence: [],
    })),
  };
}

export function summarizeContract(contract: ImplementationContract | undefined): string {
  if (!contract || contract.requirements.length === 0) return 'No explicit implementation requirements were extracted.';
  return `${contract.requirements.length} requirement(s) from the request and plan, given to the independent reviewer as acceptance criteria.`;
}

function extractRequirementTexts(source: string, kind: PlanRequirement['source']): Array<Pick<PlanRequirement, 'text' | 'source'>> {
  if (!source.trim()) return [];
  const lines = source.split(/\r?\n/);
  const requirements: Array<Pick<PlanRequirement, 'text' | 'source'>> = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const checkbox = line.match(/^[-*]\s+\[[ xX]\]\s+(.+)$/);
    const bullet = line.match(/^[-*]\s+(.+)$/);
    const numbered = line.match(/^\d+\.\s+(.+)$/);
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    const text = checkbox?.[1] ?? bullet?.[1] ?? numbered?.[1] ?? heading?.[1] ?? '';
    if (!text) continue;
    if (isNoiseRequirement(text)) continue;
    requirements.push({ text: cleanRequirement(text), source: kind });
  }

  if (!requirements.length && kind === 'original_intent') {
    const compact = cleanRequirement(source).slice(0, 280);
    if (compact) requirements.push({ text: compact, source: kind });
  }
  return requirements;
}

function dedupeRequirements(requirements: Array<Pick<PlanRequirement, 'text' | 'source'>>): Array<Pick<PlanRequirement, 'text' | 'source'>> {
  const seen = new Set<string>();
  const out: Array<Pick<PlanRequirement, 'text' | 'source'>> = [];
  for (const requirement of requirements) {
    const key = requirement.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(requirement);
  }
  return out;
}

function cleanRequirement(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/^`|`$/g, '').trim();
}

function isNoiseRequirement(text: string): boolean {
  return /^(summary|assumptions|test plan|key changes|interfaces and types|research basis)$/i.test(text.trim());
}

function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
