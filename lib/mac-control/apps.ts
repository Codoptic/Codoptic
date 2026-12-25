/** Apps the agent may never use, whatever the person answers. */
export interface MacApp {
  id: string;
  name: string;
  open: boolean;
}

const PASSWORDS = 'keeps passwords or keys';
const COMMANDS = 'can run commands, which have their own approval in Codoptic';
const SYSTEM = 'controls this Mac';
const FILES = 'opens any file or app on this Mac: use your own file tools';
const BROWSER = 'is a browser: use the user_browser tool, which asks before each action';

/** By bundle id, with everything under it: web apps saved from a browser are pages of it. */
const BLOCKED: Record<string, string> = {
  'com.apple.Passwords': PASSWORDS, 'com.apple.keychainaccess': PASSWORDS, 'com.1password.': PASSWORDS, 'com.agilebits.': PASSWORDS, 'com.bitwarden.': PASSWORDS, 'com.lastpass.': PASSWORDS, 'com.dashlane.': PASSWORDS, 'com.callpod.': PASSWORDS,
  'org.keepassxc.': PASSWORDS, 'in.sinew.': PASSWORDS, 'com.nordpass.': PASSWORDS, 'com.nordsec.nordpass': PASSWORDS, 'me.proton.pass.': PASSWORDS, 'com.markmcguill.strongbox': PASSWORDS, 'com.outercorner.': PASSWORDS, 'com.okta.': PASSWORDS, 'com.authy.': PASSWORDS,
  'com.ledger.': PASSWORDS, 'io.trezor.': PASSWORDS, 'com.exodus.': PASSWORDS, 'exodusmovement.': PASSWORDS, 'com.apple.PassKit': PASSWORDS, 'com.apple.Wallet': PASSWORDS,
  'com.apple.Terminal': COMMANDS, 'com.googlecode.iterm2': COMMANDS, 'dev.warp.': COMMANDS, 'com.mitchellh.ghostty': COMMANDS, 'net.kovidgoyal.kitty': COMMANDS, 'org.alacritty': COMMANDS, 'com.github.wez.wezterm': COMMANDS, 'co.zeit.hyper': COMMANDS, 'org.tabby': COMMANDS, 'com.termius': COMMANDS, 'com.panic.': COMMANDS, 'com.barebones.': COMMANDS, 'com.siber.': PASSWORDS, 'org.torproject.': BROWSER, 'ru.yandex.desktop.yandex-browser': BROWSER, 'com.naver.whale': BROWSER,
  'com.apple.ScriptEditor2': COMMANDS, 'com.apple.Automator': COMMANDS, 'com.apple.shortcuts': COMMANDS, 'com.raycast.': COMMANDS, 'com.runningwithcrayons.': COMMANDS, 'com.microsoft.VSCode': COMMANDS, 'com.microsoft.VSCodeInsiders': COMMANDS, 'com.todesktop.230313mzl4w4u92': COMMANDS,
  'com.vscodium': COMMANDS, 'dev.zed.': COMMANDS, 'com.jetbrains.': COMMANDS, 'com.google.android.studio': COMMANDS, 'com.apple.dt.': COMMANDS, 'com.exafunction.windsurf': COMMANDS, 'com.sublimetext.': COMMANDS, 'com.anthropic.': COMMANDS, 'com.openai.': COMMANDS,
  'com.apple.systempreferences': SYSTEM, 'com.apple.ActivityMonitor': SYSTEM, 'com.apple.DiskUtility': SYSTEM, 'com.apple.MigrateAssistant': SYSTEM, 'com.apple.installer': SYSTEM, 'com.apple.SecurityAgent': SYSTEM, 'com.apple.loginwindow': SYSTEM, 'com.apple.RemoteDesktop': SYSTEM, 'com.apple.ScreenSharing': SYSTEM, 'com.codoptic.': SYSTEM, 'com.apple.finder': FILES, 'com.apple.Spotlight': FILES, 'com.apple.dock': FILES, 'com.binarynights.': FILES, 'com.cocoatech.': FILES, 'com.apple.launchpad.launcher': FILES,
  'com.google.Chrome': BROWSER, 'com.apple.Safari': BROWSER, 'com.apple.SafariTechnologyPreview': BROWSER, 'com.microsoft.edgemac': BROWSER, 'com.brave.': BROWSER, 'org.mozilla.': BROWSER, 'com.operasoftware.': BROWSER, 'com.vivaldi.': BROWSER, 'company.thebrowser.': BROWSER, 'ai.perplexity.comet': BROWSER, 'org.chromium.': BROWSER, 'com.duckduckgo.': BROWSER, 'com.kagi.': BROWSER, 'app.zen-browser.': BROWSER,
};
/** Money apps have no shared id, so these go by the name on the app. It only ever refuses more, never allows. */
const MONEY = /\b(bank|banking|paypal|wallet|coinbase|binance|kraken|revolut|venmo|monzo|transferwise|cash app|schwab|fidelity|etrade|stake|robinhood|commbank|westpac|trading|tradestation|metatrader|interactive brokers|tws)\b/i;

export function blockedReason(app: Pick<MacApp, 'id' | 'name'>): string | null {
  const id = app.id.toLowerCase();
  for (const [key, reason] of Object.entries(BLOCKED)) {
    const want = key.toLowerCase();
    if (want.endsWith('.') ? id.startsWith(want) : id === want || id.startsWith(`${want}.`)) return reason;
  }
  return MONEY.test(app.name) ? 'handles money' : null;
}

export function findApp(apps: MacApp[], wanted: string): MacApp | { error: string } {
  const name = wanted.trim().toLowerCase();
  const exact = apps.filter((app) => app.name.toLowerCase() === name || app.id.toLowerCase() === name);
  const hits = exact.length ? exact : apps.filter((app) => app.name.toLowerCase().includes(name));
  if (name && hits.length === 1) return hits[0]!;
  return { error: hits.length > 1 && name ? `Which one: ${hits.slice(0, 8).map((app) => app.name).join(', ')}?` : `There is no app called "${wanted}". Use action apps to see them.` };
}
