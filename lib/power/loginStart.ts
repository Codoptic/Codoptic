import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * The login start for Tic always on: a per-user LaunchAgent, one per copy of Codoptic (the label is kept by the folder it runs in).
 * Same way as the ask box's login agent (lib/ask-key/launchAgent.ts). It runs a small launcher script, not the app itself, so the
 * script can refuse to start twice, stop when the folder, node or build is gone, and give up after three crashes in ten minutes.
 * No KeepAlive: launchd never restarts it, so the only restarts are the launcher's own, and they are counted.
 */

/** Codes the launcher reads as the person stopping Codoptic on purpose: a clean exit, Ctrl-C (130) and TERM (143). */
export const STOP_CODES = [0, 130, 143] as const;
export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_SECONDS = 600;
/** The log is trimmed at each start once it is over this many bytes, keeping its last KEEP_BYTES. */
export const LOG_LIMIT_BYTES = 2 * 1024 * 1024;
export const LOG_KEEP_BYTES = 200 * 1024;
/** launchd gives a login agent only these; the app's own PATH is saved next to them when Tic always on is turned on. */
const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

export function loginStartLabel(root: string): string {
  return `com.codoptic.always-on.${createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 10)}`;
}

export const loginAgentFile = (home: string, label: string) => path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A shell word in single quotes: a `'` inside becomes `'\''`, so no path can add a command. */
const shellWord = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The PATH the app runs with, saved for the login start: the folder of node first, then the app's own entries, without the
 * folders npm adds for one run (node_modules/.bin, node-gyp-bin).
 */
export function launchPath(current: string | undefined, nodeDir: string): string {
  const kept = (current ?? '').split(':').filter((entry) => entry && entry !== nodeDir && !entry.endsWith('node_modules/.bin') && !entry.includes('node-gyp-bin'));
  return [...new Set([nodeDir, ...kept])].join(':');
}

/**
 * At a start, the fresh PATH replaces the saved one only when it still has node's folder and is not shorter. A start from a
 * launchd job or a stripped environment would otherwise overwrite the full PATH with a short one.
 */
export function pathToKeep(saved: string, fresh: string, nodeDir: string): string {
  const hasNode = fresh.split(':').includes(nodeDir);
  if (!hasNode || fresh.length < saved.length) return saved || fresh;
  return fresh;
}

export function renderLoginAgent(input: { label: string; script: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${esc(input.label)}</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>${esc(input.script)}</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`;
}

/**
 * The launcher. It sets the saved PATH, trims a big log, and refuses to start when the folder, node, the local server script or
 * the build is missing (exit codes say which). It does nothing when Codoptic already answers on its port. It starts the app the
 * way `npm start` does (scripts/local-server.mjs), and restarts a crash after a short wait, at most three crashes within ten minutes.
 * A stop by the person (exit 0, 130 or 143) is never restarted. `CODOPTIC_RESTART_WAIT` shortens the wait for tests only.
 */
export function renderLauncher(input: { root: string; node: string; port: number; log: string; path: string }): string {
  const root = shellWord(input.root);
  const node = shellWord(input.node);
  const log = shellWord(input.log);
  const pathValue = [input.path, ...SYSTEM_PATH].join(':');
  return `#!/bin/sh
# Written by Codoptic for this copy of itself. Removed when Tic always on is turned off.
PATH=${shellWord(pathValue)}
export PATH
ROOT=${root}
NODE=${node}
PORT=${input.port}
LOG=${log}
LOCAL="$ROOT/scripts/local-server.mjs"
log() { printf '%s %s\\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG" | tr -d ' ')" -gt ${LOG_LIMIT_BYTES} ]; then
  tail -c ${LOG_KEEP_BYTES} "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi
if [ ! -d "$ROOT" ]; then log "Codoptic's folder is missing: $ROOT"; exit 66; fi
# An upgrade (Homebrew keeps each version in its own folder) removes the node that was saved: the one on the PATH takes its place.
if [ ! -x "$NODE" ]; then NODE=$(command -v node) || { log "Node is missing. Install it, then open Codoptic once."; exit 78; }; fi
if [ ! -f "$ROOT/.next/BUILD_ID" ] || [ ! -f "$LOCAL" ]; then log "Codoptic is not built in $ROOT"; exit 66; fi
if /usr/bin/curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/"; then log "Codoptic is already open on port $PORT"; exit 0; fi
WAIT=\${CODOPTIC_RESTART_WAIT:-20}
CRASHES=0
LAST=0
cd "$ROOT" || exit 66
log "Starting Codoptic on port $PORT"
while :; do
  "$NODE" "$LOCAL" start -H 127.0.0.1 -p "$PORT" >> "$LOG" 2>&1
  CODE=$?
  case "$CODE" in
    ${STOP_CODES.join('|')}) log "Codoptic stopped ($CODE)."; exit 0 ;;
  esac
  NOW=$(date +%s)
  if [ $((NOW - LAST)) -gt ${CRASH_WINDOW_SECONDS} ]; then CRASHES=0; fi
  CRASHES=$((CRASHES + 1))
  LAST=$NOW
  log "Codoptic stopped with $CODE (crash $CRASHES of ${CRASH_LIMIT})."
  if [ "$CRASHES" -ge ${CRASH_LIMIT} ]; then log "Not starting it again. Open Codoptic to check the log."; exit 1; fi
  sleep "$WAIT"
done
`;
}
