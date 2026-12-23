export const CODE_SPACE_AGENT_MODES = ['ask', 'plan', 'code'] as const;

export type CodeSpaceAgentMode = (typeof CODE_SPACE_AGENT_MODES)[number];

export interface CodeSpaceAgentModeMeta {
  mode: CodeSpaceAgentMode;
  label: string;
  description: string;
  accentClassName: string;
  buttonClassName: string;
  menuItemClassName: string;
  readOnly: boolean;
  createsPlanMarkdown: boolean;
}

export const DEFAULT_CODE_SPACE_AGENT_MODE: CodeSpaceAgentMode = 'code';

export const CODE_SPACE_AGENT_MODE_META: Record<CodeSpaceAgentMode, CodeSpaceAgentModeMeta> = {
  ask: {
    mode: 'ask',
    label: 'Ask',
    description: 'Answer questions from project context without changing files.',
    accentClassName: 'text-accent-cool',
    buttonClassName: 'border-ink-700 bg-ink-800 text-accent-cool hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-accent-cool hover:bg-ink-850',
    readOnly: true,
    createsPlanMarkdown: false,
  },
  plan: {
    mode: 'plan',
    label: 'Plan',
    description: 'Analyze deeply, clarify scope, and write an editable markdown plan.',
    accentClassName: 'text-warn',
    buttonClassName: 'border-ink-700 bg-ink-800 text-warn hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-warn hover:bg-ink-800',
    readOnly: false,
    createsPlanMarkdown: true,
  },
  code: {
    mode: 'code',
    label: 'Code',
    description: 'Analyze, plan, and proceed toward implementation.',
    accentClassName: 'text-accent',
    buttonClassName: 'border-ink-700 bg-ink-800 text-accent hover:border-ink-600 hover:bg-ink-700',
    menuItemClassName: 'text-accent hover:bg-accent/15',
    readOnly: false,
    createsPlanMarkdown: false,
  },
};

export function normalizeCodeSpaceAgentMode(value: unknown): CodeSpaceAgentMode {
  if (value === 'ask' || value === 'plan' || value === 'code') return value;
  if (value === 'agent' || value === 'edit' || value === 'debug' || value === 'review' || value === 'chat') return 'code';
  return DEFAULT_CODE_SPACE_AGENT_MODE;
}

export function getCodeSpaceAgentModeMeta(mode: unknown): CodeSpaceAgentModeMeta {
  return CODE_SPACE_AGENT_MODE_META[normalizeCodeSpaceAgentMode(mode)];
}

export function isCodeSpaceReadOnlyMode(mode: unknown): boolean {
  return getCodeSpaceAgentModeMeta(mode).readOnly;
}

export function isCodeSpacePlanMode(mode: unknown): boolean {
  return normalizeCodeSpaceAgentMode(mode) === 'plan';
}
