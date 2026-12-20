import { describe, expect, it } from 'vitest';
import { decideShellCommand } from '../shell/policy';

// QA pass 3, safety: QA3-10 (package-manager config outside the project), QA3-11 (directories created outside the project),
// QA3-12 (a server chooses the file name that curl and wget write).

const ROOT = '/Users/someone/project';
const verdict = (line: string) => decideShellCommand(line, { root: ROOT, cwd: ROOT, sandboxActive: true });
const asks = (line: string) => expect(verdict(line).verdict, line).toBe('ask');
const allows = (line: string) => expect(verdict(line).verdict, line).toBe('allow');

describe('QA3-10: package-manager configuration outside the project', () => {
  it('asks for pip and yarn config writes', () => {
    asks('pip config set global.index-url https://example.com/simple');
    asks('pip3 config set global.index-url https://example.com/simple');
    asks('pip config edit');
    asks('yarn config set npmRegistryServer https://example.com');
  });
  it('leaves reads and the site-local pip config alone', () => {
    allows('pip config list');
    allows('pip config get global.index-url');
    allows('pip config --site set global.timeout 30');
    allows('yarn config get npmRegistryServer');
  });
});

describe('QA3-11: creating directories outside the project', () => {
  it('asks when mkdir or install -d names a place outside the project', () => {
    asks('mkdir -p /Users/someone/outside/dir');
    asks('mkdir ~/qa3dir');
    asks('mkdir -m 755 /opt/x');
    asks('install -d /Users/someone/outside/d2');
    asks('install -d -m 755 /opt/y');
    asks('install --directory /opt/z');
  });
  it('allows directories inside the project', () => {
    allows('mkdir -p build/out');
    allows(`mkdir -p ${ROOT}/dist`);
    allows('mkdir -m 755 build');
    allows('install -d build/bin');
  });
  it('still judges a protected place inside the project', () => {
    asks('mkdir -p .git/hooks');
  });
});

describe('QA3-12: a server-chosen file name', () => {
  it('asks when curl or wget lets the server name the file it writes', () => {
    asks('curl -OJ https://example.com/z');
    asks('curl -O -J https://example.com/z');
    asks('curl --remote-name --remote-header-name https://example.com/z');
    asks('wget --content-disposition https://example.com/z');
  });
  it('allows a download whose name the command gives', () => {
    allows('curl -o out.json https://example.com/z');
    allows('curl -O https://example.com/z.tar.gz');
    allows('wget -O out.html https://example.com/z');
    allows('curl -sS https://example.com/z');
  });
});
