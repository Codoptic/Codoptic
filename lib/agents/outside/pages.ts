import type { OutsideAgentId, OwnAgentId } from './types';

/** Where each agent's own maker says how to install it. */
export const AGENT_PAGES: Record<Exclude<OutsideAgentId, OwnAgentId>, string> = {
  'claude-code': 'https://claude.com/product/claude-code',
  codex: 'https://github.com/openai/codex',
  antigravity: 'https://antigravity.google',
  opencode: 'https://opencode.ai',
  cursor: 'https://cursor.com/docs/cli/acp',
  grok: 'https://x.ai/cli',
  copilot: 'https://github.com/features/copilot/cli/',
  gemini: 'https://geminicli.com',
  goose: 'https://github.com/block/goose',
  kilo: 'https://kilo.ai',
  kimi: 'https://moonshotai.github.io/kimi-cli/',
  qwen: 'https://github.com/QwenLM/qwen-code',
  cline: 'https://cline.bot/cli',
  kiro: 'https://kiro.dev/docs/cli/acp/',
  droid: 'https://factory.ai/product/cli',
  auggie: 'https://www.augmentcode.com',
  vibe: 'https://mistral.ai/products/vibe',
};
