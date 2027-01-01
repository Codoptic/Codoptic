/**
 * Servers Codoptic runs inside its own process (BuiltinServerSpec). Each one is joined to the session by the SDK's in-memory
 * transport, so nothing is started and no token crosses a command line or an environment. Only Codoptic adds them (configuredServers).
 */
import { InMemoryTransport, type Transport } from '@modelcontextprotocol/client';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { BuiltinServerSpec } from './configFile';
import { createGoogleServer } from '../../../google/server';
import type { AppId } from '../../../google/scopes';
import { createMicrosoftServer } from '../../../microsoft/server';
import type { MicrosoftAppId } from '../../../microsoft/scopes';

export type BuiltinFactory = (spec: BuiltinServerSpec) => Server;

/** The production factory: the Google or Microsoft 365 tools with the person's own sign-in (the Keychain). Tests replace it with setBuiltinFactory. */
const production: BuiltinFactory = (spec) => (spec.builtin === 'microsoft' ? createMicrosoftServer({}, spec.apps as MicrosoftAppId[]) : createGoogleServer({}, spec.apps as AppId[]));
let factory: BuiltinFactory = production;

/** A test seam. Production never calls it. */
export function setBuiltinFactory(next: BuiltinFactory | undefined): void {
  factory = next ?? production;
}

/** The client's end of a new in-memory link; the built-in server answers on the other end. */
export function createBuiltinTransport(spec: BuiltinServerSpec): Transport {
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  const server = factory(spec);
  void server.connect(serverEnd as unknown as Parameters<Server['connect']>[0]);
  return clientEnd as unknown as Transport;
}
