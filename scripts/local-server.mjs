#!/usr/bin/env node
// Starts `next dev` or `next start` only on a loopback address. Codoptic is a local app: its API
// runs commands and writes files, and the per-launch token is the only gate. Serving it on a LAN
// address would expose that to other machines, so a non-loopback host is refused unless the
// operator sets CODOPTIC_ALLOW_NON_LOOPBACK=1 on purpose.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { copyMonaco } from './copy-monaco.mjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The host Next will bind, from -H / --hostname (last one wins); loopback when none is given. */
export function requestedHost(args) {
  let host = '127.0.0.1';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if ((arg === '-H' || arg === '--hostname') && args[i + 1] !== undefined) host = args[i + 1];
    else if (arg.startsWith('--hostname=')) host = arg.slice('--hostname='.length);
  }
  return host;
}

/** A refusal message when the bind is not loopback and no override is set, otherwise null. */
export function bindRefusal(args, env = process.env) {
  const host = requestedHost(args).trim().toLowerCase();
  if (LOOPBACK.has(host) || env.CODOPTIC_ALLOW_NON_LOOPBACK === '1') return null;
  return `Refusing to bind Codoptic to "${host}". It serves a command runner and file writes for this machine only. Use 127.0.0.1, or set CODOPTIC_ALLOW_NON_LOOPBACK=1 to override on purpose.`;
}

/** The exit code for a child that ended. A child ended by a signal reports 128 plus the signal's number, as a shell does, so a stop is not read as a crash. */
export function exitCodeOf(code, signal) {
  if (code !== null && code !== undefined) return code;
  return signal ? 128 + (os.constants.signals[signal] ?? 0) : 0;
}

function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode !== 'dev' && mode !== 'start') {
    console.error('usage: local-server.mjs <dev|start> [next options]');
    process.exit(2);
  }
  const refusal = bindRefusal(rest);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const args = requestedHost(rest) === '127.0.0.1' && !rest.some((arg) => arg === '-H' || arg === '--hostname' || arg.startsWith('--hostname='))
    ? [mode, '-H', '127.0.0.1', ...rest]
    : [mode, ...rest];
  copyMonaco();
  const command = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const child = spawn(command, ['next', ...args], { stdio: 'inherit' });
  child.on('exit', (code, signal) => process.exit(exitCodeOf(code, signal)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
