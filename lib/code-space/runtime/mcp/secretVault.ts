import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { McpError } from './errors';
import type { SecretKeychain } from './keychain';

/**
 * The encryption for the secret file. One random 256-bit key lives in the Keychain (as 64 ASCII hex characters). Each value is
 * sealed with AES-256-GCM under a fresh nonce, and the account name is bound in as additional data, so a value moved to another
 * account name does not open. Errors never carry the value or the key.
 */

export interface Cipher {
  seal(account: string, plaintext: string): string;
  open(account: string, sealed: string): string;
}

export const KEY_ACCOUNT = 'secret-file-key';

export function makeCipher(key: Buffer): Cipher {
  return {
    seal(account, plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(account, 'utf8'));
      const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64')).join('.');
    },
    open(account, sealed) {
      const parts = sealed.split('.').map((part) => Buffer.from(part, 'base64'));
      const [iv, tag, data] = parts;
      if (parts.length !== 3 || !iv || !tag || !data || iv.length !== 12 || tag.length !== 16) throw unreadable(account);
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(account, 'utf8'));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      } catch {
        throw unreadable(account);
      }
    },
  };
}

function unreadable(account: string): McpError {
  return new McpError('mcp_secret_unreadable', `the stored entry ${account.slice(0, 40)} cannot be read: it was changed, or it belongs to another name; sign in to it again`);
}

/**
 * The cipher for the file, with its key from the Keychain. A missing key is created only when the file holds nothing sealed. When
 * sealed entries exist and the key is gone, this refuses: the file is never overwritten silently.
 */
export function keychainKeyProvider(keychain: SecretKeychain): (hasSealed: boolean) => Promise<Cipher> {
  return async (hasSealed) => {
    let hex = await keychain.get(KEY_ACCOUNT);
    if (hex === null) {
      if (hasSealed) {
        throw new McpError('mcp_key_lost', 'the key for the stored sign-ins is no longer in the Keychain, so they cannot be read: sign in to each server again');
      }
      hex = randomBytes(32).toString('hex');
      await keychain.set(KEY_ACCOUNT, hex);
    }
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new McpError('mcp_key_invalid', 'the key in the Keychain is not in the expected form');
    return makeCipher(Buffer.from(hex, 'hex'));
  };
}
