/** The secret store a sign-in keeps its client secret and refresh token in: the macOS Keychain in production, a fake in tests. */
export interface SecretStore {
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  remove(account: string): Promise<void>;
}
