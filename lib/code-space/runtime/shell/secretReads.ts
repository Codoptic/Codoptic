import os from 'node:os';
import path from 'node:path';
import { isSecretFilePath } from '../repoMap';
import { resolveReal } from '../realPath';
import { programName } from './argv';
import type { SimpleCommand } from './parse';

/**
 * Which secrets a shell command would read or copy (decided with the user on 2026-12-23: keys, credentials and .env files
 * need the person's approval at every autonomy level; any other file outside the project stays readable, so a long run is
 * not interrupted). read_file already refused these files; `cat ~/.ssh/id_rsa`, and `cp ~/.ssh/id_rsa notes.txt` followed by
 * read_file, went around it.
 *
 * It reads the words of the command, so a script that opens a secret by itself is not seen here.
 */

/** Programs that name files without printing or copying what is in them. */
const NAMES_ONLY = new Set(['ls', 'test', '[', '[[', 'stat', 'file', 'du', 'which', 'basename', 'dirname', 'realpath', 'readlink', 'echo', 'printf', 'rm', 'rmdir', 'touch', 'mkdir', 'chmod', 'chown', 'cd', 'pushd', 'popd', 'export', 'unset', 'true', 'false', 'pwd', 'ssh-add']);
/** Programs whose first plain word is a pattern or a script, not a file. */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'gawk', 'jq', 'perl']);
/** Programs whose last plain word is where they write. */
const WRITES_LAST = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'scp']);
/** Programs that read every file under a folder they are given. */
const WALKERS = new Set(['rg', 'tar', 'zip', 'rsync', 'cp', 'scp', 'ditto', 'cpio']);
const GIT_PRINTS = new Set(['show', 'diff', 'blame', 'cat-file', 'log', 'grep']);
/** Credential stores in the home folder that carry no telling file name. */
const HOME_STORES = ['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.gcloud', '.password-store', '.docker/config.json', '.config/gcloud', '.config/gh', '.git-credentials', '.codoptic/alerts', 'Library/Keychains'];
/** Names a pattern outside the project is tried against. */
const SAMPLE_NAMES = ['.env', '.env.local', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519', 'credentials'];

function within(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/** One path segment against a shell pattern. `*` and `?` do not match a leading dot, as in the shell. Linear in time. */
export function segmentMatches(pattern: string, name: string): boolean {
  if (name.startsWith('.') && !pattern.startsWith('.')) return false;
  const simple = pattern.replace(/\[[^\]]*\]/g, '?').replace(/\{[^}]*\}/g, '*');
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < simple.length && simple[p] === '*') {
      star = p++;
      mark = n;
    } else if (p < simple.length && (simple[p] === '?' || simple[p] === name[n])) {
      p += 1;
      n += 1;
    } else if (star !== -1) {
      p = star + 1;
      n = ++mark;
    } else return false;
  }
  while (simple[p] === '*') p += 1;
  return p === simple.length;
}

function expandHome(word: string, home: string): string {
  return word.replace(/^~(?=\/|$)/, home).replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home);
}

/** True when an absolute path is a secret, or a pattern that reaches one. */
function isSecret(target: string, root: string, home: string): boolean {
  const judged = (candidate: string): boolean => {
    const segments = candidate.split(path.sep);
    // Repository internals are not secrets, except the config, whose remote URLs can hold a token.
    const git = segments.indexOf('.git');
    if (git !== -1 && !(segments.length === git + 2 && segments[git + 1] === 'config')) return false;
    if (HOME_STORES.some((store) => within(path.join(home, store), candidate))) return true;
    return isSecretFilePath(within(root, candidate) ? path.relative(root, candidate) || '.' : candidate);
  };
  if (!/[*?[{]/.test(target)) return judged(target) || judged(resolveReal(target));
  if (judged(target)) return true;
  const segments = target.split(path.sep);
  const at = segments.findIndex((segment) => /[*?[{]/.test(segment));
  const base = segments.slice(0, at).join(path.sep) || path.sep;
  if (base === home && HOME_STORES.some((store) => segmentMatches(segments[at]!, store.split('/')[0]!))) return true;
  const last = segments[segments.length - 1]!;
  return /[*?[{]/.test(last) && (!within(root, base) || last.startsWith('.')) && SAMPLE_NAMES.some((name) => segmentMatches(last, name));
}

/** The secrets this command names in a place it reads from, as written. */
export function secretReads(cmd: SimpleCommand, argv: string[], root: string, cwd: string): string[] {
  const home = os.homedir();
  const found = new Set<string>();
  const check = (word: string) => {
    if (!word || /^https?:/i.test(word)) return;
    const expanded = expandHome(word, home);
    if (isSecret(path.resolve(cwd, expanded), root, home)) found.add(word.slice(0, 120));
  };
  for (const redirect of cmd.redirects) if (/^\d*<>?$/.test(redirect.op)) check(redirect.target);
  if (!argv.length) return [...found];
  const name = programName(argv[0]!);
  if (NAMES_ONLY.has(name)) return [...found];
  let words = argv.slice(1);
  if (name === 'git') {
    const sub = words.find((word) => !word.startsWith('-'));
    if (!sub || !GIT_PRINTS.has(sub)) return [...found];
    words = words.slice(words.indexOf(sub) + 1);
  }
  if (name === 'find' && !words.some((word) => word.startsWith('-exec') || word.startsWith('-ok'))) return [...found];
  // `--env-file` loads the variables into the program; nothing is printed.
  words = words.filter((word, index) => !word.startsWith('--env-file') && words[index - 1] !== '--env-file');
  const plain = words.map((word, index) => ({ word, index })).filter(({ word }) => !word.startsWith('-') || word === '-');
  const skip = new Set<number>();
  const patternGiven = words.some((word) => /^-(e|f)$/.test(word) || /^--(regexp|file|expression)/.test(word));
  if ((PATTERN_FIRST.has(name) || (name === 'git' && argv.includes('grep'))) && !patternGiven && plain[0]) skip.add(plain[0].index);
  // After `-e` comes a pattern for grep and sed, but code for node, python, ruby and perl: that is read for the files it names.
  const inlineCode = /^(python[0-9.]*|node|deno|ruby|perl|php)$/.test(name);
  words.forEach((word, index) => {
    if (inlineCode) return;
    if (word === '-e' || word === '--regexp' || word === '--expression') skip.add(index + 1);
  });
  if (WRITES_LAST.has(name) && plain.length > 1 && !words.some((word) => word === '-t' || word.startsWith('--target-directory'))) skip.add(plain[plain.length - 1]!.index);
  words.forEach((word, index) => {
    if (inlineCode && /\s|[('"`]/.test(word)) {
      // Only the text in quotes: `item.key` is a property, './server.key' a file.
      for (const literal of word.matchAll(/(['"`])((?:(?!\1).)*)\1/g)) check(literal[2]!);
      return;
    }
    if (skip.has(index)) return;
    check(word);
    // `-d @.env`, `--file=.env`, `HEAD:.env`, `open('.env')`: the path is part of the word.
    for (const piece of word.split(/[\s'"`(),;=:@<>|]+/)) if (piece && piece !== word) check(piece);
  });
  // `grep -r x ~` and `tar c ~` read the credential folders without naming them.
  const recursive = WALKERS.has(name) || (/^(e|f)?grep$/.test(name) && words.some((word) => /^-[A-Za-z]*[rR]/.test(word) || word.startsWith('--recursive') || word.startsWith('--dereference-recursive')));
  if (recursive) {
    for (const { word, index } of plain) {
      if (!skip.has(index) && within(path.resolve(cwd, expandHome(word, home)), home)) found.add(`${word.slice(0, 120)} (holds your credential folders)`);
    }
  }
  return [...found];
}
