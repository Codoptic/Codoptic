/**
 * Picks a line icon from the words of a row, tab or card: the first keyword that matches wins. A row whose words match no
 * keyword gets no icon, rather than one picked by its position. Pure.
 */
const RULES: Array<[RegExp, string]> = [
  [/\b(home|house|stay|rent|property)\b/i, 'home'],
  [/\b(search|find|browse|explore)\b/i, 'search'],
  [/\b(message|messages|chat|inbox|mail|email|contact)\b/i, 'mail'],
  [/\b(profile|account|user|people|team|staff|walkers?|members?)\b/i, 'users'],
  [/\b(speed|fast|quick|power|energy|boost|charge)\b/i, 'bolt'],
  [/\b(ride|bike|trip|route|map|location|pickup|address|near)\b/i, 'pin'],
  [/\b(deliver|delivery|truck|ship|shipping|dispatch|transport|van)\b/i, 'truck'],
  [/\b(coffee|cup|tea|drink|cafe|café|brew|roast|food|kitchen)\b/i, 'cup'],
  [/\b(book|learn|course|lesson|study|guide|read)\b/i, 'book'],
  [/\b(calendar|date|day|week|month|booking|appointment)\b/i, 'calendar'],
  [/\b(wallet|wallets|money|bank|cash)\b/i, 'wallet'],
  [/\b(time|hour|hours|minute|minutes|clock|duration|wait|schedule)\b/i, 'clock'],
  [/\b(secure|safe|safety|lock|unlock|insured|insurance|protect|privacy|shield|trust)\b/i, 'shield'],
  [/\b(pet|pets|dog|dogs|care|heart|love|family)\b/i, 'heart'],
  [/\b(eco|green|plant|garden|organic|leaf|nature|sustainable)\b/i, 'leaf'],
  [/\b(sun|summer|warm|bright)\b/i, 'sun'],
  [/\b(star|rating|review|favourite|favorite)\b/i, 'star'],
  [/\b(chart|stats?|growth|revenue|sales|deposits?|arrears|figures?)\b/i, 'chart'],
  [/\b(settings?|gear|options|config\w*)\b/i, 'gear'],
  [/\b(online|web|website|site|global)\b/i, 'globe'],
  [/\b(phone|call)\b/i, 'phone'],
  [/\b(photo|picture|camera|image)\b/i, 'camera'],
  [/\b(done|complete|completed|paid|confirmed|success)\b/i, 'check'],
  [/\b(add|new|create)\b/i, 'plus'],
];

/** The icon name for a row's words, or undefined when no word says what the icon should show. */
export function iconFor(words: string): string | undefined {
  return RULES.find(([re]) => re.test(words))?.[1];
}

/** Every icon name the keywords can return, for a test to check against the icon set. */
export const ICON_WORD_NAMES: readonly string[] = [...new Set(RULES.map(([, name]) => name))];
