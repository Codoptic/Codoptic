/**
 * How the editor's top bar fits between 768 and 1440 px: labels collapse to icons, and the commands that do not fit move to the
 * More menu. Pure class choices, so the rule is in one place and tested.
 */
import type { HeaderItem } from './headerItems';

/** Below 1440 px these live in the More menu rather than the top bar. */
export const MORE_BELOW_WIDE: ReadonlySet<string> = new Set(['export', 'to-code', 'present', 'actual']);

/** The class of a top-bar slot. `phoneHidden` is the existing rule that hides a command on a phone. */
export function headerSlotClass(item: HeaderItem, phoneHidden: boolean): string {
  if (MORE_BELOW_WIDE.has(item.id)) return 'hidden min-[1440px]:inline-flex';
  if (item.desktopOnly) return 'hidden lg:inline-flex';
  return phoneHidden ? 'hidden md:inline-flex' : 'inline-flex';
}

/** The class of a command's words. With an icon the words show only at 1440 px and up; text-only commands keep them. */
export function headerTextClass(item: HeaderItem): string | undefined {
  return item.icon ? 'hidden min-[1440px]:inline' : undefined;
}
