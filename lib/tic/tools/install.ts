/**
 * add_package and install_software. Each is an install, so its describe names the exact names and the registry; it runs free only
 * when the person named it in their own words and nothing outside is in view (asked.ts, policy.ts). Otherwise it asks once with
 * those names.
 */
import type { ToolSpec } from '@/lib/agent/providers/types';
import { addPackages, installSoftware, packagesFolder, parseSpecs, registryOf, splitNames, type Exec } from '../packages/install';
import { object, text, type TicTool, type ToolAction, type ToolOutcome } from '../tool';

export interface InstallDeps {
  folder?: string;
  exec?: Exec;
  python?: string;
  npm?: string;
  brew?: string;
}

const failed = (message: string): ToolOutcome => ({ text: message, failed: true });

/** The real command runner: no shell, a fixed environment, and a timeout. Nothing is run with sudo. */
export const liveExec: Exec = async (command, args, options) => {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    const child = execFile(command, args, { cwd: options.cwd, env: options.env as NodeJS.ProcessEnv, timeout: options.timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const raw = error ? (error as { code?: unknown }).code : 0;
      resolve({ code: typeof raw === 'number' ? raw : 1, stdout: String(stdout), stderr: String(stderr) });
    });
    options.signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  });
};

export function installTools(deps: InstallDeps = {}): TicTool[] {
  const folder = deps.folder ?? packagesFolder();
  const exec = deps.exec ?? liveExec;
  const packageSpec: ToolSpec = {
    name: 'add_package',
    description: 'Install Python or npm packages for scripts, from the official registries, by exact name. Nothing in them runs when they install. Versions are pinned.',
    inputSchema: object({
      language: { type: 'string', description: 'python or javascript.' },
      names: { type: 'array', items: { type: 'string' }, description: 'The package names, such as pandas or lodash.' },
    }, ['language', 'names']),
  };
  const softwareSpec: ToolSpec = {
    name: 'install_software',
    description: 'Install one Homebrew formula or cask by its exact name. Runs with no sudo.',
    inputSchema: object({
      name: { type: 'string', description: 'The exact Homebrew name, such as jq.' },
      cask: { type: 'boolean', description: 'True for a cask (an app).' },
    }, ['name']),
  };
  return [
    {
      spec: packageSpec,
      describe: (input): ToolAction => {
        const language = /^(py|python|python3)$/iu.test(text(input.language, 20)) ? 'python' : /^(js|node|npm|javascript)$/iu.test(text(input.language, 20)) ? 'javascript' : undefined;
        const parsed = language ? parseSpecs(language, splitNames(input.names)) : { error: 'Say python or javascript.' };
        if ('error' in parsed || !language) return { kind: 'reach', target: 'package registry', installs: true, preview: `Install packages: ${'error' in parsed ? parsed.error : ''}` };
        return {
          kind: 'reach',
          target: registryOf(language),
          installs: true,
          asked: { kind: 'install', items: parsed.bare, reversible: true },
          preview: `Install ${parsed.specs.join(', ')} for scripts, from ${registryOf(language)}. Nothing in them runs while they install.`,
        };
      },
      async run(input, context): Promise<ToolOutcome> {
        const language = /^(py|python|python3)$/iu.test(text(input.language, 20)) ? 'python' : /^(js|node|npm|javascript)$/iu.test(text(input.language, 20)) ? 'javascript' : undefined;
        if (!language) return failed('Say python or javascript.');
        const parsed = parseSpecs(language, splitNames(input.names));
        if ('error' in parsed) return failed(parsed.error);
        const done = await addPackages({ language, specs: parsed, folder, exec, python: deps.python, npm: deps.npm, signal: context?.signal });
        if (!done.ok) return failed(done.why);
        return { text: `Installed ${parsed.specs.join(', ')} for scripts. ${done.pins.length} packages are there now, each at a fixed version.` };
      },
    },
    {
      spec: softwareSpec,
      describe: (input): ToolAction => {
        const name = text(input.name, 80);
        const command = `brew install ${input.cask === true ? '--cask ' : ''}${name}`;
        return { kind: 'reach', target: 'Homebrew', installs: true, asked: { kind: 'install', items: [name], reversible: true }, preview: `Run: ${command}` };
      },
      async run(input, context): Promise<ToolOutcome> {
        const done = await installSoftware({ name: text(input.name, 80), cask: input.cask === true, exec, brew: deps.brew, signal: context?.signal });
        if (!done.ok) return failed(done.why);
        return { text: `Ran ${done.command}. It is installed.` };
      },
    },
  ];
}
