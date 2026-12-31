import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { askKeyDir } from './settings';

/** The small ask box app, separate from the mac-control helper, so that helper and its rules are not touched. */
export const ASK_KEY_APP_ID = 'com.codoptic.askkey';
export const ASK_KEY_APP_NAME = 'Codoptic Ask';
const run = promisify(execFile);

export const versionOf = (source: string, icon: string): string =>
  createHash('sha256').update(source).update(icon).digest('hex').slice(0, 12);

/** Builds when the app is missing or was built from other code. An app of another maker in the same place is never replaced. */
export function buildNeeded(input: { version: string; appExists: boolean; appIsOurs: boolean; built: string | null }): boolean | 'taken' {
  if (input.appExists && !input.appIsOurs) return 'taken';
  if (input.appExists && input.built === input.version) return false;
  return true;
}

export const swiftMissingMessage = () => 'The Swift compiler is missing. In Terminal, run xcode-select --install, then try again.';

const source = () => path.join(/* turbopackIgnore: true */ process.cwd(), 'extensions', 'ask-key', 'main.swift');
const icon = () => path.join(/* turbopackIgnore: true */ process.cwd(), 'extensions', 'mac-helper', 'Codoptic.icns');
/** Where the app goes: /Applications for the person, and inside the state folder when a test sets one. */
export function appFolder(): string {
  if (process.env.CODOPTIC_STATE_DIR) return path.join(askKeyDir(), 'app');
  return existsSync('/Applications') ? '/Applications' : path.join(process.env.HOME ?? '', 'Applications');
}
export const appPath = () => path.join(appFolder(), `${ASK_KEY_APP_NAME}.app`);
export const binaryPath = () => path.join(appPath(), 'Contents', 'MacOS', 'askkey');
const isOurs = (app: string) => {
  try {
    return readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8').includes(`<string>${ASK_KEY_APP_ID}</string>`);
  } catch {
    return false;
  }
};

/** Compiles the Swift source, signs it ad hoc and puts it in place. Throws a plain message for the Settings page. */
export async function buildAskKeyApp(): Promise<void> {
  const src = readFileSync(source(), 'utf8');
  const version = versionOf(src, readFileSync(icon()).toString('base64'));
  const markFile = path.join(askKeyDir(), 'built');
  const built = existsSync(markFile) ? readFileSync(markFile, 'utf8').trim() : null;
  const need = buildNeeded({ version, appExists: existsSync(appPath()), appIsOurs: isOurs(appPath()), built });
  if (need === 'taken') throw new Error(`There is another app called ${ASK_KEY_APP_NAME} in ${appFolder()}. Move or rename it, then try again.`);
  if (need === false) return;
  mkdirSync(askKeyDir(), { recursive: true, mode: 0o700 });
  const next = path.join(askKeyDir(), 'next.app');
  rmSync(next, { recursive: true, force: true });
  mkdirSync(path.join(next, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(path.join(next, 'Contents', 'Resources'), { recursive: true });
  copyFileSync(icon(), path.join(next, 'Contents', 'Resources', 'Codoptic.icns'));
  writeFileSync(path.join(next, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${ASK_KEY_APP_ID}</string>
<key>CFBundleName</key><string>${ASK_KEY_APP_NAME}</string>
<key>CFBundleIconFile</key><string>Codoptic</string>
<key>CFBundleExecutable</key><string>askkey</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
  try {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    await run('/usr/bin/xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${arch}-apple-macosx14.0`, source(), '-o', path.join(next, 'Contents', 'MacOS', 'askkey')], { timeout: 180_000 });
    await run('/usr/bin/codesign', ['--force', '--sign', '-', next], { timeout: 30_000 });
  } catch (error) {
    const said = String((error as { stderr?: string }).stderr ?? error);
    console.error('[ask box build]', said.slice(0, 2_000));
    throw new Error(/xcode-select|developer tools|unable to find utility|active developer/i.test(said) ? swiftMissingMessage() : 'The ask box could not be built on this Mac. The reason is in Codoptic’s log.');
  }
  mkdirSync(appFolder(), { recursive: true });
  rmSync(appPath(), { recursive: true, force: true });
  renameSync(next, appPath());
  writeFileSync(markFile, version);
}
