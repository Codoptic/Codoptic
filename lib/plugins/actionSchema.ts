import { z } from 'zod';

/**
 * The shape of a Plugins page action, checked strictly: an unknown field is refused, and a value is kept to a size a person would
 * type. A key is a value like any other here; it is never echoed back by the route.
 */
const appId = z.string().min(1).max(32).regex(/^[a-z][a-z0-9-]*$/);
const permission = z.enum(['allow', 'ask', 'block']);
const defaults = z.strictObject({ read: permission, write: permission });
const text = (max: number) => z.string().min(1).max(max);

/** The Add by address boxes read these too, so a person is stopped at the length the server takes. */
export const PLUGIN_NAME_MAX = 64;
export const PLUGIN_WHERE_MAX = 2048;
export const PLUGIN_KEY_MAX = 4096;

export const PluginActionSchema = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('connect'), id: appId, defaults: defaults.optional(), key: text(4096).optional(), clientId: text(256).optional(), values: z.record(z.string().max(32), text(1024)).optional() }),
  z.strictObject({ do: z.literal('add'), name: text(PLUGIN_NAME_MAX), url: text(PLUGIN_WHERE_MAX).optional(), command: text(512).optional(), key: text(PLUGIN_KEY_MAX).optional() }),
  z.strictObject({ do: z.literal('reconnect'), id: appId }),
  z.strictObject({ do: z.literal('check'), id: appId }),
  z.strictObject({ do: z.literal('disconnect'), id: appId }),
  z.strictObject({ do: z.literal('remove'), id: appId }),
  z.strictObject({ do: z.literal('turn'), id: appId, on: z.boolean() }),
  z.strictObject({ do: z.literal('agent'), id: appId, agent: z.enum(['code', 'tic']), on: z.boolean() }),
  z.strictObject({ do: z.literal('defaults'), id: appId, defaults }),
  z.strictObject({ do: z.literal('permission'), id: appId, tool: text(200), permission }),
]);
