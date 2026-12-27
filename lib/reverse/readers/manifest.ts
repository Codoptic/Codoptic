import { addFact, ReverseRefusal, type Scan } from '../scan';

const DEP_GROUPS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const MAX_LOCKED = 5_000;

function parseJson(text: string, what: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value as Record<string, unknown>;
  } catch {
    throw new ReverseRefusal(`${what} is not valid JSON`);
  }
}

/**
 * package.json. For the app's own code: its name, version, licence and each dependency with its range. For a
 * library (under node_modules or vendor): one summary line, and nothing when it has no name.
 */
export function readPackageJson(scan: Scan, file: string, text: string, library = false): void {
  const pkg = parseJson(text, file);
  if (library) {
    if (typeof pkg.name !== 'string' || !pkg.name) return;
    const version = typeof pkg.version === 'string' ? pkg.version : '?';
    addFact(scan, { kind: 'library', where: file, text: `${pkg.name} ${version}`, key: pkg.name, value: version, how: 'library: package.json summary' });
    return;
  }
  const how = 'package.json: manifest fields';
  const name = typeof pkg.name === 'string' ? pkg.name : '(no name)';
  const version = typeof pkg.version === 'string' ? pkg.version : '(no version)';
  const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? Object.keys(pkg.dependencies as object) : [];
  if (typeof pkg.name === 'string') scan.manifests.push({ path: file, name, version, main: typeof pkg.main === 'string' ? pkg.main : undefined, deps });
  addFact(scan, { kind: 'package', where: `${file}#name`, text: `${name} ${version}`, key: name, value: version, how });
  if (typeof pkg.license === 'string') addFact(scan, { kind: 'licence', where: `${file}#license`, text: `license: ${pkg.license}`, key: name, value: pkg.license, how });
  for (const group of DEP_GROUPS) {
    const deps = pkg[group];
    if (!deps || typeof deps !== 'object') continue;
    for (const [dep, range] of Object.entries(deps as Record<string, unknown>).slice(0, scan.limits.maxMembers)) {
      addFact(scan, { kind: 'dependency', where: `${file}#${group}.${dep}`, text: `${dep}: ${String(range)}`, key: dep, value: String(range), how });
    }
  }
}

/** package-lock.json: every locked package with its exact version. */
export function readPackageLock(scan: Scan, file: string, text: string): void {
  const lock = parseJson(text, file);
  const packages = lock.packages as Record<string, { version?: string }> | undefined;
  const how = 'package-lock.json: locked versions';
  const entries = packages ? Object.entries(packages).filter(([key]) => key.startsWith('node_modules/')) : [];
  for (const [key, info] of entries.slice(0, MAX_LOCKED)) {
    const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
    addFact(scan, { kind: 'locked_version', where: `${file}#${key}`, text: `${name} ${info.version ?? '?'}`, key: name, value: info.version ?? '?', how });
  }
}

/** yarn.lock: each resolved entry and its version. Read by line, since the format is not JSON. */
export function readYarnLock(scan: Scan, file: string, text: string): void {
  const lines = text.split('\n');
  let header: string | null = null;
  let headerLine = 0;
  lines.forEach((line, i) => {
    if (/^\S.*:$/.test(line)) {
      header = (line.replace(/:$/, '').split(',')[0] ?? '').replace(/"/g, '').trim();
      headerLine = i + 1;
      return;
    }
    const version = /^\s+version "?([^"\s]+)"?/.exec(line);
    if (version && header) {
      const name = header.slice(0, header.lastIndexOf('@') > 0 ? header.lastIndexOf('@') : header.length);
      addFact(scan, { kind: 'locked_version', where: `${file}:${headerLine}`, text: `${name} ${version[1]}`, key: name, value: version[1], how: 'yarn.lock: resolved versions' });
      header = null;
    }
  });
}
