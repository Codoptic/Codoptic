import type { LineRpc } from '@/lib/browser-bridge/rpc';
import type { MacApp } from '@/lib/mac-control/apps';
import type { Source } from './hub';

/** Two to three pictures a second: the helper takes each one whole, so more would only keep the Mac busy. */
const EVERY_MS = 400;

/** A window of a Mac app the person allowed, live. Watched only: the person's own mouse is already on it. */
export function appSource(app: MacApp, rpc: LineRpc, pictures: boolean, allowed: () => boolean): Source {
  return {
    id: `app:${app.id}`,
    kind: 'app',
    where: app.name,
    title: '',
    url: '',
    usable: false,
    revealable: false,
    ...(pictures ? {} : { note: 'macOS does not allow pictures of windows yet. Turn it on in Settings, Mac apps.' }),
    watch: pictures ? async (onFrame) => {
      let on = true;
      void (async () => {
        let last = '';
        while (on && allowed()) {
          const started = Date.now();
          const shot = await rpc.send<{ data: string; width: number; height: number }>('shot', { app: app.id }).catch(() => null);
          if (on && shot && shot.data !== last) onFrame({ data: (last = shot.data), width: shot.width, height: shot.height });
          await new Promise((resolve) => setTimeout(resolve, Math.max(EVERY_MS - (Date.now() - started), shot ? 100 : 1_500)));
        }
      })();
      return () => { on = false; };
    } : undefined,
  };
}
