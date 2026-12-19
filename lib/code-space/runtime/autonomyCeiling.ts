import type { AutonomyLevel } from '@/lib/code-space/domain';

/**
 * Server-side ceiling on the autonomy a client may request.
 *
 * The browser chooses an autonomy level per run, so a compromised or confused client could ask
 * for `full_access_local` (every tool auto-approved, risky-command gate skipped). Operators can
 * lower the ceiling with CODE_SPACE_MAX_AUTONOMY, the same idea as a managed setting that disables
 * Claude Code's bypass-permissions mode. The default ceiling is the highest level, so nothing
 * changes until an operator opts in. `organization_policy` defers to tool metadata and is never clamped.
 */
const ORDER: AutonomyLevel[] = ['suggest_only', 'approval_required', 'auto_safe_tools', 'sandbox_autonomy', 'full_access_local'];

export function autonomyCeiling(env: Record<string, string | undefined> = process.env): AutonomyLevel {
  const raw = env.CODE_SPACE_MAX_AUTONOMY?.trim();
  if (!raw) return 'full_access_local';
  // An operator who set the ceiling meant to restrict it. A typo (suggest-only) must not lift the
  // limit to the highest level, so an unrecognised value fails closed.
  return ORDER.includes(raw as AutonomyLevel) ? (raw as AutonomyLevel) : 'suggest_only';
}

export interface ClampResult<T> {
  value: T;
  clamped: boolean;
  ceiling: AutonomyLevel;
}

export function clampAutonomy(requested: AutonomyLevel, env: Record<string, string | undefined> = process.env): ClampResult<AutonomyLevel> {
  const ceiling = autonomyCeiling(env);
  const rank = ORDER.indexOf(requested);
  // An unknown level is not trusted: it becomes the most restrictive one (audit L6). It used to pass through unchanged.
  // "organization_policy" is a known level that defers to each tool's own metadata, so it is not clamped here.
  if (rank < 0 && requested === 'organization_policy') return { value: requested, clamped: false, ceiling };
  if (rank < 0) return { value: 'suggest_only', clamped: true, ceiling };
  return rank > ORDER.indexOf(ceiling) ? { value: ceiling, clamped: true, ceiling } : { value: requested, clamped: false, ceiling };
}

/** The `full_access_local` scale profile unlocks the same trust, so it obeys the same ceiling. */
export function clampScaleProfile<T extends string | undefined>(profile: T, env: Record<string, string | undefined> = process.env): ClampResult<T | 'deep'> {
  const ceiling = autonomyCeiling(env);
  if (profile === 'full_access_local' && ORDER.indexOf(ceiling) < ORDER.indexOf('full_access_local')) {
    return { value: 'deep', clamped: true, ceiling };
  }
  return { value: profile, clamped: false, ceiling };
}
