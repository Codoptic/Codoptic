import { createHash } from 'node:crypto';
import type { ImplementationContract, PlanRequirement } from '@/lib/code-space/core';

// The run's requirement ledger starts from the approved plan's Acceptance section: one requirement per checkable line, with
// ids R1, R2... in order. It used to split the request and plan by punctuation and keep the first 24 lines, so a long spec
// lost the rest without a word. A run with no plan declares its requirements itself (declare_work, see workTracker.ts).

export function createImplementationContract(prompt: string, planMarkdown = ''): ImplementationContract {
  const now = Date.now();
  return {
    id: `contract:${hashText(`${prompt}\n${planMarkdown}`).slice(0, 12)}`,
    sourcePromptHash: hashText(prompt),
    createdAt: now,
    updatedAt: now,
    requirements: acceptanceLines(planMarkdown).map((text, index) => ({
      id: requirementId(index + 1),
      text,
      source: 'plan_acceptance',
      status: 'open',
      evidence: [],
    })),
  };
}

export function requirementId(number: number): string {
  return `R${number}`;
}

export function summarizeContract(contract: ImplementationContract | undefined): string {
  if (!contract || contract.requirements.length === 0) {
    return 'No acceptance criteria yet. The plan has no Acceptance section, so the run declares its requirements with declare_work.';
  }
  const met = contract.requirements.filter((item) => item.status !== 'open').length;
  return `${met} of ${contract.requirements.length} requirement(s) met or not applicable. Ids: ${contract.requirements.map((item) => item.id).join(', ')}.`;
}

/** Each checkable line under the plan's `## Acceptance` heading: a bullet, a checkbox or a numbered item. Any later heading ends the section. */
export function acceptanceLines(planMarkdown: string): string[] {
  const lines = planMarkdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s+Acceptance\b/i.test(line.trim()));
  if (start === -1) return [];
  const items: string[] = [];
  for (const rawLine of lines.slice(start + 1)) {
    const line = rawLine.trim();
    if (/^#{1,6}\s/.test(line)) break;
    const text = line.match(/^[-*]\s+\[[ xX]\]\s+(.+)$/)?.[1] ?? line.match(/^[-*]\s+(.+)$/)?.[1] ?? line.match(/^\d+[.)]\s+(.+)$/)?.[1];
    if (!text) continue;
    const cleaned = cleanRequirement(text);
    if (cleaned && !items.includes(cleaned)) items.push(cleaned);
  }
  return items;
}

export function cleanRequirement(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  // A line wrapped whole in one code span is the code span; a span inside a sentence is kept as written.
  return text.match(/^`([^`]+)`$/)?.[1] ?? text;
}

/** A requirement without a number yet, for one the model declares after the plan. */
export function declaredRequirement(text: string, contract: ImplementationContract): PlanRequirement {
  return {
    id: requirementId(contract.requirements.length + 1),
    // A number the model wrote itself ("R1: ", "2.", "- ") would repeat the id shown beside it.
    text: cleanRequirement(text.replace(/^\s*(?:[-*\u2022]\s+)?(?:R?\d+[.):]\s*)?/, '')),
    source: 'declared',
    status: 'open',
    evidence: [],
  };
}

function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
