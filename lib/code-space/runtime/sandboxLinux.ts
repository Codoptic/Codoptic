import { ownCopyOf } from './stateFolders';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOL_BIN_DENY, linkedGit, spellings, writableFolders } from './sandboxPaths';
import { terminalApprovalFile } from '../../security/terminalApproval';

/**
 * The Linux shell sandbox: bubblewrap when it is installed, Landlock where it is not (decided with the user). The same write
 * set as the macOS profile: the project, temporary folders, `/dev` and the tool caches. Reads and the network stay open.
 *
 * What each can hold:
 * - bubblewrap mounts the system read-only, the writable folders on top, and the protected files that exist read-only on
 *   top of those. It cannot protect a file that does not exist yet.
 * - Landlock can only allow folders, never carve a read-only file out of an allowed folder, so under it the instruction
 *   files, MCP config and git hooks inside the project are protected by the approval policy alone. Codoptic's own state is
 *   outside every writable folder, so it stays unwritable under both.
 * If neither is available the sandbox is off and the app says so (sandboxStatus).
 */
export interface LinuxPolicyInput {
  root: string;
  home?: string;
  tmp?: string[];
  network: boolean;
  protectProject?: boolean;
  /** An escalated command: nothing confined except Codoptic's own state. */
  minimal?: boolean;
  stateFiles?: string[];
  /** The state folder when CODOPTIC_STATE_DIR moves it: read-only for every command. */
  stateDirs?: string[];
  /** The whole project is mounted read-only (bubblewrap only; see readOnlyShellAvailable). */
  readOnlyProject?: boolean;
}

const SKIPPED_FOLDERS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', 'vendor', '.venv', '__pycache__']);
const STEERING_FILE = /^(AGENTS|CLAUDE|INSTRUCTIONS|PROJECT_RULES)\.md$|^AGENTS\.override\.md$|^\.?mcp\.json$/i;
const WALK_LIMIT = 6000;
const WALK_DEPTH = 5;

/** The protected files that exist now inside the project: bubblewrap can only mount over what is there. */
function steeringPaths(root: string): string[] {
  const found: string[] = [];
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > WALK_DEPTH || visited > WALK_LIMIT) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      visited += 1;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && STEERING_FILE.test(entry.name)) found.push(full);
      else if (entry.isFile() && entry.name === 'hooks.json' && path.basename(dir) === '.agent') found.push(full);
      else if (entry.isDirectory()) {
        if (entry.name === '.git') {
          for (const inside of ['hooks', 'config']) if (existsSync(path.join(full, inside))) found.push(path.join(full, inside));
        } else if (entry.name === '.codoptic' || (entry.name === 'rules' && path.basename(dir) === '.cursor')) {
          found.push(full);
        } else if (!SKIPPED_FOLDERS.has(entry.name)) walk(full, depth + 1);
      }
    }
  };
  walk(root, 0);
  return found;
}

export function linuxPolicyPaths(input: LinuxPolicyInput): { writable: string[]; readOnly: string[] } {
  const home = input.home ?? os.homedir();
  const tmp = input.tmp ?? [os.tmpdir(), '/tmp', '/var/tmp'];
  const writable = input.minimal ? [] : writableFolders(input.root, home, tmp, existsSync);
  const readOnly = new Set<string>();
  const hold = (file: string) => {
    for (const item of spellings(file)) if (existsSync(item)) readOnly.add(item);
  };
  hold(path.join(home, '.codoptic'));
  for (const file of input.stateFiles ?? []) hold(file);
  for (const dir of input.stateDirs ?? []) hold(dir);
  if (!input.minimal) {
    for (const bin of TOOL_BIN_DENY) hold(path.join(home, bin));
    // The git hooks and the root config are read-only at every level, as on macOS.
    for (const rootSpelling of spellings(input.root)) {
      hold(path.join(rootSpelling, '.git', 'hooks'));
      hold(path.join(rootSpelling, '.git', 'config'));
    }
    if (input.protectProject) for (const file of steeringPaths(input.root)) hold(file);
    const linked = linkedGit(input.root);
    for (const file of linked?.closed ?? []) hold(file);
    if (input.readOnlyProject) for (const dir of [input.root, ...(linked?.writable ?? [])]) hold(dir);
  }
  return { writable, readOnly: [...readOnly] };
}

/** The `bwrap` arguments for one command (without the `bwrap` program itself). */
export function buildBwrapArgs(input: LinuxPolicyInput, command: string, args: string[]): string[] {
  const { writable, readOnly } = linuxPolicyPaths(input);
  const out: string[] = input.minimal ? ['--bind', '/', '/'] : ['--ro-bind', '/', '/'];
  out.push('--dev-bind', '/dev', '/dev');
  for (const dir of writable) if (dir !== '/dev') out.push('--bind', dir, dir);
  // Read-only mounts come after the writable ones, so a protected file inside the project stays protected.
  // A run with its own copy works inside the closed state folder: the copy is mounted for writing again, before what stays closed in it.
  const copy = ownCopyOf(input.root);
  const around = copy ? readOnly.filter((file) => spellings(copy).some((own) => own.startsWith(`${file}${path.sep}`))) : [];
  for (const file of around) out.push('--ro-bind', file, file);
  if (copy) for (const own of spellings(input.root)) if (existsSync(own)) out.push('--bind', own, own);
  for (const file of readOnly) if (!around.includes(file)) out.push('--ro-bind', file, file);
  // A file that isn't there can't be mounted read-only. This one is read by git only when the repository turns it on, and could then name a program to run.
  const linked = input.minimal ? null : linkedGit(input.root);
  if (linked?.missingConfig && !input.readOnlyProject) out.push('--ro-bind', '/dev/null', linked.missingConfig);
  // The terminal approval secret (V4 point 1) is masked with an empty file: the shell reads nothing there. Landlock cannot mask a read.
  for (const item of spellings(terminalApprovalFile())) if (existsSync(item)) out.push('--ro-bind', '/dev/null', item);
  if (!input.network) out.push('--unshare-net');
  out.push('--die-with-parent', '--new-session', '--', command, ...args);
  return out;
}

/** Applies the Landlock ruleset, then runs the command. Exits 126 when it cannot, so nothing runs unconfined by mistake. */
const LANDLOCK_SCRIPT = `
import ctypes, json, os, struct, sys
cfg = json.loads(sys.argv[1]); cmd = sys.argv[2:]
libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long
PR_SET_NO_NEW_PRIVS = 38
def fail(msg):
    sys.stderr.write("landlock unavailable: " + msg + "\\n"); sys.exit(126)
def sc(number, *args):
    result = libc.syscall(number, *args)
    if result < 0:
        err = ctypes.get_errno(); raise OSError(err, os.strerror(err))
    return result
try:
    abi = sc(444, ctypes.c_void_p(0), ctypes.c_size_t(0), ctypes.c_uint32(1))
    handled = (1 << 13) - 1
    if abi >= 2: handled |= 1 << 13
    if abi >= 3: handled |= 1 << 14
    attr = ctypes.create_string_buffer(struct.pack("<Q", handled), 8)
    ruleset = sc(444, attr, ctypes.c_size_t(8), ctypes.c_uint32(0))
    READ = 1 | 4 | 8
    file_bits = 1 | 2 | 4 | (1 << 14 if abi >= 3 else 0)
    def allow(path, access):
        try: fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        except OSError: return
        try:
            if not os.path.isdir(path): access &= file_bits
            rule = ctypes.create_string_buffer(struct.pack("<Qi", access, fd), 12)
            sc(445, ctypes.c_int(ruleset), ctypes.c_int(1), rule, ctypes.c_uint32(0))
        finally:
            os.close(fd)
    allow("/", READ)
    for path in cfg["writable"]: allow(path, handled)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0: fail("could not set no_new_privs")
    sc(446, ctypes.c_int(ruleset), ctypes.c_uint32(0))
except OSError as error:
    fail(str(error))
os.execvp(cmd[0], cmd)
`;

export function buildLandlockInvocation(input: LinuxPolicyInput, command: string, args: string[]): { command: string; args: string[] } {
  const { writable } = linuxPolicyPaths(input);
  // An escalated command keeps full write access, so Landlock is not applied to it: only bubblewrap can hold the state files then.
  return { command: 'python3', args: ['-c', LANDLOCK_SCRIPT, JSON.stringify({ writable }), command, ...args] };
}

export type LinuxSandboxKind = 'bwrap' | 'landlock';
let probed: LinuxSandboxKind | null | undefined;

/** Which sandbox starts a process here, tried in the order the user chose: bubblewrap first. */
export function linuxSandboxKind(): LinuxSandboxKind | null {
  if (probed !== undefined) return probed;
  if (process.platform !== 'linux') return (probed = null);
  const works = (command: string, args: string[]) => {
    try {
      return spawnSync(command, args, { stdio: 'ignore', timeout: 8_000 }).status === 0;
    } catch {
      return false;
    }
  };
  if (works('bwrap', ['--ro-bind', '/', '/', '--dev-bind', '/dev', '/dev', '--die-with-parent', '--', '/bin/true'])) return (probed = 'bwrap');
  const landlock = buildLandlockInvocation({ root: '/tmp', network: true, tmp: ['/tmp'] }, '/bin/true', []);
  if (works(landlock.command, landlock.args)) return (probed = 'landlock');
  return (probed = null);
}

/** For tests: forget the probe result. */
export function resetLinuxSandboxProbe(): void {
  probed = undefined;
}
