import type { AgentId } from '@/lib/agents/outside/types';

/**
 * A mark for each agent: simple glyphs of our own that recall the product, not its logo. Always beside the name or with a label of
 * the button it is in, so it is hidden from screen readers.
 */
const COLOUR: Record<AgentId, string> = {
  codoptic: 'text-[var(--accent)]',
  'claude-code': 'text-[#c15f3c] dark:text-[#e08a68]',
  codex: 'text-[#0f7a5f] dark:text-[#4fc3a1]',
  antigravity: 'text-[#3367d6] dark:text-[#8ab4f8]',
  opencode: 'text-[#4b5563] dark:text-[#cbd5e1]',
};

function Glyph({ agent }: { agent: AgentId }) {
  switch (agent) {
    case 'claude-code':
      // A burst of eight rays.
      return <g strokeWidth="2.4" strokeLinecap="round"><path d="M12 3v6M12 15v6M3 12h6M15 12h6M5.6 5.6l4.2 4.2M14.2 14.2l4.2 4.2M18.4 5.6l-4.2 4.2M9.8 14.2l-4.2 4.2" /></g>;
    case 'codex':
      // A prompt in a hexagon.
      return <g strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z" /><path d="M9 9.5l2.6 2.5L9 14.5M13 15h2.8" /></g>;
    case 'antigravity':
      // An arch that lifts off the ground.
      return <g strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M4 18C7.5 18 8.5 4 12 4s4.5 14 8 14" /><path d="M9.5 21h5" /></g>;
    case 'opencode':
      // Two brackets around a block.
      return <g strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 4H4v16h4M16 4h4v16h-4" /><path d="M10 9h4v6h-4z" fill="currentColor" /></g>;
    default:
      // A lens over a line of work.
      return <g strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" fill="currentColor" /></g>;
  }
}

export function AgentMark({ agent, size = 18, className = '' }: { agent: AgentId; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" className={`shrink-0 ${COLOUR[agent]} ${className}`}>
      <Glyph agent={agent} />
    </svg>
  );
}
