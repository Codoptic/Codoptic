import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';

/** A passkey in software, so the tests go through the same checks as a real phone. */
export class SoftPasskey {
  readonly id = randomBytes(16);
  private readonly key: KeyObject;
  private readonly cose: Buffer;
  counter = 0;

  constructor(private readonly origin: string, private readonly rpId: string) {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' });
    // {1: 2, 3: -7, -1: 1, -2: x, -3: y}
    this.cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), Buffer.from(jwk.x!, 'base64url'), Buffer.from([0x22, 0x58, 0x20]), Buffer.from(jwk.y!, 'base64url')]);
  }

  private data(flags: number, extra = Buffer.alloc(0)): Buffer {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++this.counter);
    return Buffer.concat([createHash('sha256').update(this.rpId).digest(), Buffer.from([flags]), count, extra]);
  }

  register(challenge: string) {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.id.length);
    const auth = this.data(0x45, Buffer.concat([Buffer.alloc(16), length, this.id, this.cose]));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(auth.length);
    // {"fmt": "none", "attStmt": {}, "authData": bytes}
    const attestation = Buffer.concat([Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'), Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0, 0x68]), Buffer.from('authData'), Buffer.from([0x59]), size, auth]);
    return this.answer({ clientDataJSON: this.client('webauthn.create', challenge), attestationObject: attestation.toString('base64url'), transports: ['internal'] });
  }

  signIn(challenge: string, options: { verified?: boolean; origin?: string } = {}) {
    const auth = this.data(options.verified === false ? 0x01 : 0x05);
    const client = this.client('webauthn.get', challenge, options.origin);
    const signature = createSign('sha256').update(Buffer.concat([auth, createHash('sha256').update(Buffer.from(client, 'base64url')).digest()])).sign(this.key);
    return this.answer({ clientDataJSON: client, authenticatorData: auth.toString('base64url'), signature: signature.toString('base64url') });
  }

  private client(type: string, challenge: string, origin = this.origin): string {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false })).toString('base64url');
  }

  private answer(response: Record<string, unknown>) {
    const id = this.id.toString('base64url');
    return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response };
  }
}
