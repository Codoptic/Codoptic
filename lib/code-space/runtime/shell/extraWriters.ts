/**
 * Places that programs beyond cp, mv and tee write to, read from their arguments: downloaders, archive tools, dd,
 * rsync, chmod, ln, `npm config set`, and the output commands inside a sed or awk script (QA pass 2, QA2-03).
 * Reads are not listed. A path that cannot be judged is still returned, and the caller asks about it.
 */

interface OptionSpec {
  short?: string;
  long?: string[];
}

/** The values of the options named in `spec`: `-o X`, `-oX`, `-sSo X` (the value letter last), `--output X`, `--output=X`. */
function optionValues(args: string[], spec: OptionSpec): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') break;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq < 0 ? arg : arg.slice(0, eq);
      if (!spec.long?.includes(name)) continue;
      const value = eq < 0 ? args[i + 1] : arg.slice(eq + 1);
      if (value) out.push(value);
      if (eq < 0) i += 1;
    } else if (arg.startsWith('-') && arg.length > 1) {
      for (let k = 1; k < arg.length; k += 1) {
        if (!spec.short?.includes(arg[k]!)) continue;
        const attached = arg.slice(k + 1);
        const value = attached || args[i + 1];
        if (value) out.push(value);
        if (!attached) i += 1;
        break;
      }
    }
  }
  return out;
}

/** The words that are not options (and not an option's value for the listed value-taking short options). */
function plain(args: string[], valueShort = ''): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') { out.push(...args.slice(i + 1)); break; }
    if (arg.startsWith('-') && arg.length > 1) {
      if (!arg.startsWith('--') && valueShort.includes(arg[arg.length - 1]!) && arg.length === 2) i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** Where the output commands in a sed script (`w FILE`, `s/a/b/w FILE`) write. */
export function sedScriptTargets(args: string[]): string[] {
  const scripts: string[] = [...optionValues(args, { short: 'e', long: ['--expression'] })];
  const hasScriptOption = args.some((arg) => arg === '-e' || arg === '-f' || arg.startsWith('--expression') || arg.startsWith('--file') || (/^-[A-Za-z]*[ef]/.test(arg) && !arg.startsWith('--')));
  if (!hasScriptOption) {
    const first = plain(args)[0];
    if (first) scripts.push(first);
  }
  const out: string[] = [];
  for (const script of scripts) {
    for (const match of script.matchAll(/(?:^|[;{}\n/\d$!,\s])w\s+([^\s;}]+)/g)) out.push(match[1]!);
  }
  return out;
}

/** Where an awk script writes: `print > "file"`, `print >> "file"`, and the files of an in-place edit. */
function awkTargets(args: string[]): string[] {
  const out: string[] = [];
  const hasFile = args.some((arg) => arg === '-f' || arg.startsWith('--file'));
  const words = plain(args, 'Fvf');
  const script = hasFile ? undefined : words[0];
  if (script) for (const match of script.matchAll(/>>?\s*"([^"]+)"/g)) out.push(match[1]!);
  const inPlace = args.some((arg, i) => (arg === '-i' && args[i + 1] === 'inplace') || arg === '-iinplace' || arg === '--inplace');
  if (inPlace) out.push(...words.slice(hasFile ? 0 : 1));
  return out;
}

const TAR_CREATES = /^-?[A-Za-z]*[cru][A-Za-z]*$/;

function tarTargets(args: string[]): string[] {
  // Old style (`tar xf x.tar`) names its mode without a dash.
  const first = args[0] ?? '';
  const normalised = /^[A-Za-z]+$/.test(first) ? [`-${first}`, ...args.slice(1)] : args;
  const creates = TAR_CREATES.test(first) || args.some((arg) => arg === '--create' || arg === '--append' || arg === '--update');
  if (creates) return optionValues(normalised, { short: 'f', long: ['--file'] });
  return optionValues(normalised, { short: 'C', long: ['--directory'] });
}

function chmodTargets(args: string[]): string[] {
  // A leading `-x` can be a mode (remove execute) as well as a flag; only the usual flags are skipped.
  const words = args.filter((arg) => !(arg === '--' || arg.startsWith('--') || /^-[RfvHLPchn]+$/.test(arg)));
  const reference = args.some((arg) => arg.startsWith('--reference'));
  return reference ? words : words.slice(1);
}

/** Every place `name` writes to that `writeTargets` does not already list, or [] when it writes nowhere of interest. */
export function extraWriteTargets(name: string, args: string[]): string[] {
  switch (name) {
    case 'curl':
      return optionValues(args, { short: 'oDc', long: ['--output', '--dump-header', '--cookie-jar', '--output-dir', '--trace', '--trace-ascii', '--stderr'] });
    case 'wget':
      return optionValues(args, { short: 'OPoa', long: ['--output-document', '--directory-prefix', '--output-file', '--append-output', '--save-cookies'] });
    case 'tar': case 'bsdtar': case 'gtar':
      return tarTargets(args);
    case 'unzip':
      return optionValues(args, { short: 'd' });
    case 'dd':
      return args.filter((arg) => arg.startsWith('of=')).map((arg) => arg.slice(3));
    case 'rsync': {
      const words = plain(args);
      return words.length > 1 ? [words[words.length - 1]!] : [];
    }
    case 'chmod': case 'chown': case 'chgrp':
      return chmodTargets(args);
    case 'ln': {
      const dir = optionValues(args, { short: 't', long: ['--target-directory'] });
      if (dir.length) return dir;
      const words = plain(args);
      return words.length > 1 ? [words[words.length - 1]!] : [];
    }
    case 'npm': case 'pnpm': {
      const location = args.some((arg) => /^--(location=)?(project|workspace)/.test(arg) || arg === '-L');
      const sets = (args[0] === 'config' && ['set', 'delete', 'edit', 'fix'].includes(args[1] ?? '')) || args[0] === 'set';
      return sets && !location ? ['~/.npmrc'] : [];
    }
    case 'pip': case 'pip3': {
      // `pip config set|edit|unset` writes the user config by default; `--site` is the virtualenv's own (QA3-10).
      const sets = args[0] === 'config' && ['set', 'edit', 'unset'].includes(args.find((arg) => !arg.startsWith('-') && arg !== 'config') ?? '');
      return sets && !args.includes('--site') ? ['~/.config/pip/pip.conf'] : [];
    }
    case 'yarn':
      return args[0] === 'config' && ['set', 'unset', 'delete'].includes(args[1] ?? '') ? ['~/.yarnrc'] : [];
    case 'awk': case 'gawk': case 'mawk': case 'nawk':
      return awkTargets(args);
    default:
      return [];
  }
}

/**
 * curl `-J` / `--remote-header-name` and wget `--content-disposition` write a file whose name the server picks, so a protected
 * file name cannot be seen in the command text (QA3-12).
 */
export function serverChoosesFileName(name: string, args: string[]): boolean {
  if (name === 'curl') return args.some((arg) => arg === '--remote-header-name' || (/^-[A-Za-z]*J[A-Za-z]*$/.test(arg) && !arg.startsWith('--')));
  if (name === 'wget') return args.includes('--content-disposition');
  return false;
}
