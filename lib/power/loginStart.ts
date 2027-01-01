import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * The login start for Tic always on: a per-user LaunchAgent, one per copy of Codoptic (the label is kept by the folder it runs in).
 * Same way as the ask box's login agent (lib/ask-key/launchAgent.ts). It runs a small launcher script, not the app itself, so the
 * script can refuse to start twice, stop when the folder or node has gone, and give up after three crashes in a row.
 * No KeepAlive: launchd never restarts it, so the only restarts are the launcher's own, and they are counted.
 */

/** Codes the launcher reads as the person stopping Codoptic on purpose: a clean exit, Ctrl-C and a terminate signal. */
export const STOP_CODES = [0, 130, 143] as const;
export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_SECONDS = 600;

export function loginStartLabel(root: string): string {
  return `com.codoptic.always-on.${createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 10)}`;
}

export const loginAgentFile = (home: string, label: string) => path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A shell word in single quotes: a `'` inside becomes `'\''`, so no path can add a command. */
const shellWord = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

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
 * The launcher. It refuses to start when the folder, node or the build is missing (exit codes say which), does nothing when
 * Codoptic already answers on its port, and restarts a crash after a short wait, at most three crashes within ten minutes.
 * `CODOPTIC_RESTART_WAIT` shortens the wait for tests only; the login agent never sets it.
 */
export function renderLauncher(input: { root: string; node: string; port: number; log: string }): string {
  const root = shellWord(input.root);
  const node = shellWord(input.node);
  const log = shellWord(input.log);
  return `#!/bin/sh
# Written by Codoptic for this copy of itself. Removed when Tic always on is turned off.
ROOT=${root}
NODE=${node}
PORT=${input.port}
LOG=${log}
NEXT="$ROOT/node_modules/next/dist/bin/next"
log() { printf '%s %s\\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG"; }
if [ ! -d "$ROOT" ]; then log "Codoptic's folder is missing: $ROOT"; exit 66; fi
if [ ! -x "$NODE" ]; then log "Node is missing: $NODE"; exit 78; fi
if [ ! -f "$ROOT/.next/BUILD_ID" ] || [ ! -f "$NEXT" ]; then log "Codoptic is not built in $ROOT"; exit 66; fi
if /usr/bin/curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/"; then log "Codoptic is already open on port $PORT"; exit 0; fi
WAIT=\${CODOPTIC_RESTART_WAIT:-20}
CRASHES=0
LAST=0
cd "$ROOT" || exit 66
log "Starting Codoptic on port $PORT"
while :; do
  "$NODE" "$NEXT" start -H 127.0.0.1 -p "$PORT" >> "$LOG" 2>&1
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
