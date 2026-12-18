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
