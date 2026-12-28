/** What a tool of Tic's is: what it does (so the rules can judge it) and how to run it. */
import type { ToolSpec } from '@/lib/agent/providers/types';
import type { ActionKind } from './policy';
import type { Via } from './types';

export interface ToolAction {
  kind: ActionKind;
  target?: string;
  toOwner?: boolean;
  /** What will happen, shown when the person is asked. */
  preview?: string;
}

export interface ToolOutcome {
  text: string;
  failed?: boolean;
  private?: boolean;
  untrusted?: boolean;
  addresses?: string[];
}

export interface ToolContext {
  ticId: string;
  via: Via;
  signal?: AbortSignal;
  /** The conversation holds private data: whatever is stored from it must be marked so, by code and not by the model. */
  private?: boolean;
}

export interface TicTool {
  spec: ToolSpec;
  describe(input: Record<string, unknown>): ToolAction;
  /** Used instead of describe when the tool has to look first, as a click does: what it would do depends on the page. */
  assess?(input: Record<string, unknown>): Promise<ToolAction>;
  /** A fuller preview for the person when the tool has to ask, such as the title behind an id. */
  detail?(input: Record<string, unknown>): Promise<string | undefined>;
  run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
}

export const text = (value: unknown, max = 20_000): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export const object = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', properties, required, additionalProperties: false });
