import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Which pages a change can alter. Decided from the project's framework (its package.json and file-based routing), the import
 * graph of the source files, and the kinds of file changed. Never from the words of the request or the model's prose.
 */

const execFileAsync = promisify(execFile);

/** The most pages one run checks; the home page first. Each page is loaded at two widths. */
export const MAX_CHECKED_ROUTES = 4;

const MAX_SCANNED_FILES = 5_000;
const MAX_SCANNED_BYTES = 512 * 1024;

/** Files a browser can render or that a page pulls in for its look or behaviour. */
const RENDERED_FILE = /\.(?:tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less|mdx|ts|js|mjs|cjs|mts|cts)$/i;
/** Files whose imports are read for the graph. */
const IMPORTING_FILE = /\.(?:tsx|jsx|ts|js|mjs|cjs|mts|cts|vue|svelte|astro)$/i;
/** Config every page is built with: a change here can alter any page. */
const GLOBAL_CONFIG = /(?:^|\/)(?:(?:next|vite|astro|nuxt|svelte|webpack|rollup)\.config|tailwind\.config|postcss\.config)\.[cm]?[jt]s$/i;
const SKIPPED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.output', 'coverage', '.agent']);
const RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.astro', '.css', '.scss', '.sass', '.less', '.json', '.html'];
const IMPORT_SPECIFIER = /\bfrom\s+['"]([^'"\n]+)['"]|\bimport\s*\(?\s*['"]([^'"\n]+)['"]|\brequire\(\s*['"]([^'"\n]+)['"]\s*\)|@import\s+(?:url\(\s*)?['"]([^'"\n]+)['"]/g;

export type WebFramework = 'next' | 'sveltekit' | 'nuxt' | 'astro' | 'static' | 'spa';

export interface WebTargets {
  framework: WebFramework;
  /** Concrete paths to open, home page first. */
  routes: string[];
  /** One line for the run: what was changed and which page it reaches. */
  reason: string;
}

/** The framework's dependency names, checked in order. A project with none of them and an index.html is a static site. */
const FRAMEWORK_DEPENDENCIES: Array<[string, WebFramework]> = [
  ['next', 'next'],
  ['@sveltejs/kit', 'sveltekit'],
  ['nuxt', 'nuxt'],
  ['astro', 'astro'],
];
const UI_DEPENDENCIES = ['react', 'preact', 'vue', 'svelte', 'solid-js', '@angular/core', 'vite'];

export async function detectFramework(root: string): Promise<WebFramework | null> {
  const pkg = await readPackageJson(root);
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) } as Record<string, string>;
  for (const [name, framework] of FRAMEWORK_DEPENDENCIES) if (name in deps) return framework;
  if (UI_DEPENDENCIES.some((name) => name in deps)) return 'spa';
  if (await exists(path.join(root, 'index.html'))) return 'static';
  return null;
}

/**
 * The pages a change can reach, from the changed files. Null when the change reaches no page of a project whose pages are
 * files (so nothing a browser shows can have changed). A single-page app has no page files, so any UI change is checked on /.
 */
export async function webTargetsFor(root: string, changedPaths: string[]): Promise<WebTargets | null> {
  const framework = await detectFramework(root);
  if (!framework) return null;
  const changed = changedPaths.map(toPosix).filter((file) => file && !file.startsWith('.agent/'));
  const hasUi = changed.some((file) => RENDERED_FILE.test(file) || GLOBAL_CONFIG.test(file));
  if (!hasUi) return null;

  const files = await projectFiles(root);
  const pages = pageFiles(framework, files);
  const dependents = await importGraph(root, files, framework, pages);
  const routeOf = new Map(pages.map((page) => [page.file, page.route] as const));

  const reached = new Map<string, string>();
  let reachedDynamic = false;
  const global = changed.find((file) => GLOBAL_CONFIG.test(file));
  for (const file of changed) {
    if (!RENDERED_FILE.test(file)) continue;
    for (const page of reachablePages(file, dependents, routeOf)) {
      if (page.route === null) reachedDynamic = true;
      else if (!reached.has(page.route)) reached.set(page.route, file);
    }
  }
  if (global) for (const page of pages) if (page.route !== null) reached.set(page.route, global);

  if (!reached.size) {
    // A project whose pages are files reaches none of them: a helper that no page imports renders nothing.
    if (framework !== 'spa' && !reachedDynamic) return null;
    const first = changed.find((file) => RENDERED_FILE.test(file)) ?? changed[0] ?? '';
    return { framework, routes: ['/'], reason: `${first} is not imported by a page this check can open, so the home page is checked` };
  }

  const routes = [...reached.keys()].sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b))).slice(0, MAX_CHECKED_ROUTES);
  const [sourceRoute] = [...reached.entries()];
  const reason = `${sourceRoute?.[1] ?? changed[0]} renders on ${routes.join(', ')}`;
  return { framework, routes, reason };
}

interface PageFile {
  file: string;
  /** The concrete path a browser opens, or null when the route has a parameter that cannot be filled in. */
  route: string | null;
}

/** The page files of a framework that routes by file name, and the concrete path each one serves. */
export function pageFiles(framework: WebFramework, files: string[]): PageFile[] {
  const pages: PageFile[] = [];
  for (const file of files) {
    const route = routeForFile(framework, file);
    if (route !== undefined) pages.push({ file, route });
  }
  return pages;
}

/** undefined when the file is not a page of this framework. */
function routeForFile(framework: WebFramework, file: string): string | null | undefined {
  if (framework === 'next') {
    const app = /^(?:src\/)?app\/((?:.*\/)?)page\.(?:tsx|jsx|ts|js)$/.exec(file);
    if (app) return routeFromSegments(app[1]!.split('/'), { dropGroups: true });
    const pages = /^(?:src\/)?pages\/(.+)\.(?:tsx|jsx|ts|js)$/.exec(file);
    if (pages && !/^(?:_|api\/)/.test(pages[1]!) && !pages[1]!.split('/').some((segment) => segment.startsWith('_'))) return routeFromSegments(pages[1]!.split('/'));
    return undefined;
  }
  if (framework === 'sveltekit') {
    const page = /^src\/routes\/((?:.*\/)?)\+page\.svelte$/.exec(file);
    return page ? routeFromSegments(page[1]!.split('/'), { dropGroups: true }) : undefined;
  }
  if (framework === 'nuxt') {
    const page = /^pages\/(.+)\.vue$/.exec(file);
    return page ? routeFromSegments(page[1]!.split('/')) : undefined;
  }
  if (framework === 'astro') {
    const page = /^src\/pages\/(.+)\.(?:astro|md|mdx|html)$/.exec(file);
    if (!page || page[1]!.split('/').some((segment) => segment.startsWith('_'))) return undefined;
    return routeFromSegments(page[1]!.split('/'));
  }
  if (framework === 'static') {
    const page = /^((?:[^/]+\/)*)([^/]+)\.html$/.exec(file);
    if (!page || /^(?:public|node_modules|dist|build)\//.test(file)) return undefined;
    const dirs = page[1] ? page[1].slice(0, -1).split('/') : [];
    // A static server serves each file at its own name, so the address keeps .html; index.html is its folder.
    if (page[2] === 'index') return routeFromSegments(dirs, {});
    return `/${[...dirs, `${page[2]}.html`].join('/')}`;
  }
  return undefined;
}

/** Route segments to a path: groups and slots drop out, a parameter means no concrete path, index is the folder itself. */
function routeFromSegments(segments: string[], options: { dropGroups?: boolean } = {}): string | null {
  const kept = segments.filter((segment) => segment && !(options.dropGroups && (/^\(.*\)$/.test(segment) || segment.startsWith('@'))));
  if (kept.some((segment) => segment.includes('['))) return null;
  const clean = kept.filter((segment) => segment !== 'index');
  return clean.length ? `/${clean.join('/')}` : '/';
}

/** Files of the project, as git sees them (tracked and not ignored), or a walk when this is not a repository. */
async function projectFiles(root: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout.split('\0').filter(Boolean).slice(0, MAX_SCANNED_FILES).map(toPosix);
  } catch {
    return walk(root, '', []);
  }
}

async function walk(root: string, relative: string, out: string[]): Promise<string[]> {
  if (out.length >= MAX_SCANNED_FILES) return out;
  const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= MAX_SCANNED_FILES) break;
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) await walk(root, rel, out);
    } else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/**
 * Importee → the files that depend on it. A page also depends on the layout above it, which Next and SvelteKit wrap around
 * every page in the folder, and on Next's _app for every page of the pages router.
 */
async function importGraph(root: string, files: string[], framework: WebFramework, pages: PageFile[]): Promise<Map<string, Set<string>>> {
  const fileSet = new Set(files);
  const dependents = new Map<string, Set<string>>();
  const link = (importee: string, importer: string) => {
    const set = dependents.get(importee) ?? new Set<string>();
    set.add(importer);
    dependents.set(importee, set);
  };
  for (const file of files) {
    if (!IMPORTING_FILE.test(file)) continue;
    const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '');
    if (!text || text.length > MAX_SCANNED_BYTES) continue;
    for (const match of text.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
      if (!specifier) continue;
      const target = resolveImport(file, specifier, fileSet);
      if (target) link(target, file);
    }
  }
  for (const layout of files.filter((file) => isLayout(framework, file))) {
    const dir = path.posix.dirname(layout);
    for (const page of pages) {
      const pageDir = path.posix.dirname(page.file);
      if (dir === '.' || pageDir === dir || pageDir.startsWith(`${dir}/`) || page.file === layout) link(layout, page.file);
    }
  }
  return dependents;
}

function isLayout(framework: WebFramework, file: string): boolean {
  if (framework === 'next') return /(?:^|\/)(?:app\/(?:.*\/)?(?:layout|template)|pages\/_app)\.(?:tsx|jsx|ts|js)$/.test(file);
  if (framework === 'sveltekit') return /^src\/routes\/(?:.*\/)?\+layout\.svelte$/.test(file);
  return false;
}

/** The file an import names, when it is inside the project. Aliases @/ and ~/ are tried under src/ and at the root. */
function resolveImport(fromFile: string, specifier: string, files: Set<string>): string | null {
  const bare = specifier.split(/[?#]/)[0]!;
  const bases: string[] = [];
  if (bare.startsWith('.')) bases.push(path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), bare)));
  else if (/^[@~]\//.test(bare)) bases.push(`src/${bare.slice(2)}`, bare.slice(2));
  else return null;
  for (const base of bases) {
    const candidates = [base];
    if (/\.(?:m?js|cjs|jsx)$/.test(base)) candidates.push(base.replace(/\.(?:m?js|cjs|jsx)$/, '.ts'), base.replace(/\.(?:m?js|cjs|jsx)$/, '.tsx'));
    for (const stem of candidates) {
      if (files.has(stem)) return stem;
      for (const extension of RESOLVE_EXTENSIONS) if (files.has(`${stem}${extension}`)) return `${stem}${extension}`;
      for (const extension of RESOLVE_EXTENSIONS) if (files.has(`${stem}/index${extension}`)) return `${stem}/index${extension}`;
    }
  }
  return null;
}

/** The page entries a changed file reaches by following its dependents, itself included when it is a page. */
function reachablePages(start: string, dependents: Map<string, Set<string>>, routeOf: Map<string, string | null>): Array<{ route: string | null }> {
  const found: Array<{ route: string | null }> = [];
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const file = queue.shift()!;
    if (routeOf.has(file)) found.push({ route: routeOf.get(file) ?? null });
    for (const dependent of dependents.get(file) ?? []) {
      if (seen.has(dependent)) continue;
      seen.add(dependent);
      queue.push(dependent);
    }
  }
  return found;
}

async function readPackageJson(root: string): Promise<{ dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  } catch {
    return null;
  }
}

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(() => true, () => false);
}

function toPosix(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}
