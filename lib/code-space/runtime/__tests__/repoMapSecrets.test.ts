import { describe, expect, it } from 'vitest';
import { isSecretFilePath } from '../repoMap';

describe('isSecretFilePath', () => {
  it.each([
    '.env', '.env.local', 'config/secrets.json', 'config/secrets.prod.yaml', 'deploy/credentials.json', 'credentials', 'tls/server.key',
    'id_rsa', 'cert.pem', '.npmrc', '.pgpass', 'k8s/kubeconfig', 'sa/service-account-prod.json', '.codoptic-cache/api-token', 'api-token',
  ])('treats %s as secret', (file) => {
    expect(isSecretFilePath(file)).toBe(true);
  });

  it.each(['.env.example', 'src/secretary.ts', 'README.md', 'docs/credentials-policy.md', 'src/keys.ts', 'package.json'])('allows %s', (file) => {
    expect(isSecretFilePath(file)).toBe(false);
  });
});

describe('context readers refuse secret files (audit C4)', () => {
  it('safeReadTextFile and listRepositoryFiles never return a secret file', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const path = await import('node:path');
    const { safeReadTextFile, listRepositoryFiles } = await import('../repoMap');
    const root = await mkdtemp(path.join(process.cwd(), '.tmp-secret-read-'));
    try {
      await mkdir(path.join(root, 'config'), { recursive: true });
      await writeFile(path.join(root, 'config', 'secrets.json'), '{"token":"hunter2"}', 'utf8');
      await writeFile(path.join(root, 'config', 'app.json'), '{"name":"x"}', 'utf8');
      expect(await safeReadTextFile(root, 'config/secrets.json')).toBeNull();
      expect(await safeReadTextFile(root, 'config/app.json')).toContain('"name"');
      const files = await listRepositoryFiles(root);
      expect(files).toContain('config/app.json');
      expect(files).not.toContain('config/secrets.json');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('treats mcp.json and .mcp.json as secret, since they can hold API keys (audit MCP-2)', () => {
    expect(isSecretFilePath('mcp.json')).toBe(true);
    expect(isSecretFilePath('.mcp.json')).toBe(true);
    expect(isSecretFilePath('config/mcp.json')).toBe(true);
    expect(isSecretFilePath('docs/mcp.json.md')).toBe(false);
  });
});
