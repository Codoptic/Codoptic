import path from 'node:path';

/** The login agent for the ask box. It starts the app at login and is never kept alive: when the person quits it, it stays quit. */
export const ASK_KEY_AGENT_ID = 'com.codoptic.askkey';
export const launchAgentFile = (home: string) => path.join(home, 'Library', 'LaunchAgents', `${ASK_KEY_AGENT_ID}.plist`);

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function renderLaunchAgent(input: { app: string; socket: string; url: string; keyCode: number; modifiers: number }): string {
  const args = [input.app, '--socket', input.socket, '--url', input.url, '--key', String(input.keyCode), '--mods', String(input.modifiers)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${ASK_KEY_AGENT_ID}</string>
<key>ProgramArguments</key><array>${args.map((arg) => `<string>${esc(arg)}</string>`).join('')}</array>
<key>RunAtLoad</key><true/>
<key>ProcessType</key><string>Interactive</string>
</dict></plist>
`;
}
