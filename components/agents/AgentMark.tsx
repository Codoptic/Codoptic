import type { AgentId } from '@/lib/agents/outside/types';

/**
 * Each agent's own mark, so it is known at a glance. Always beside the name or with a label of the button it is in, so it is hidden
 * from screen readers. The Claude Code and OpenCode paths are from Simple Icons (CC0), Codex and Antigravity from Lobe Icons (MIT);
 * the marks belong to their owners. Codoptic's is a lens over a line of work.
 */
const COLOUR: Record<AgentId, string> = {
  codoptic: 'text-[var(--accent)]',
  'claude-code': 'text-[#c15f3c] dark:text-[#e08a68]',
  codex: 'text-[#0f7a5f] dark:text-[#4fc3a1]',
  antigravity: 'text-[#3367d6] dark:text-[#8ab4f8]',
  opencode: 'text-[#4b5563] dark:text-[#cbd5e1]',
};

const MARK: Record<Exclude<AgentId, 'codoptic'>, string> = {
  'claude-code': 'M21 10.5h3v3h-3v3h-1.5v3H18v-3h-1.5v3H15v-3H9v3H7.5v-3H6v3H4.5v-3H3v-3H0v-3h3v-6h18Zm-15 0h1.5v-3H6Zm10.5 0H18v-3h-1.5z',
  codex: 'M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z',
  antigravity: 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z',
  opencode: 'M22 24H2V0h20zM17 4.8H7v14.4h10z',
};

export function AgentMark({ agent, size = 18, className = '' }: { agent: AgentId; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none" className={`shrink-0 ${COLOUR[agent]} ${className}`}>
      {agent === 'codoptic' ? (
        <g stroke="currentColor" strokeWidth="2.2"><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3" fill="currentColor" /></g>
      ) : (
        <path d={MARK[agent]} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
      )}
    </svg>
  );
}
