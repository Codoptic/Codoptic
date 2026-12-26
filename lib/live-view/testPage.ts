import type { CDPSession, Page } from '@playwright/test';
import type { Source } from './hub';

/** The separate browser page tests use when the person's own is not connected, or when a test needs an empty one. */
export function pageSource(id: string, page: Page, url: string): Source {
  let cdp: Promise<CDPSession> | null = null;
  const session = () => (cdp ??= page.context().newCDPSession(page));
  return {
    id,
    kind: 'tests',
    where: 'Test browser',
    title: '',
    url,
    usable: true,
    revealable: false,
    watch: async (onFrame) => {
      const to = await session();
      const heard = (frame: { data: string; sessionId: number; metadata: { deviceWidth: number; deviceHeight: number } }) => {
        onFrame({ data: frame.data, width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight });
        setTimeout(() => void to.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined), 80);
      };
      to.on('Page.screencastFrame', heard);
      await to.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1440, maxHeight: 1440 }).catch((error) => { to.off('Page.screencastFrame', heard); throw error; });
      return async () => {
        to.off('Page.screencastFrame', heard);
        await to.send('Page.stopScreencast').catch(() => undefined);
      };
    },
    input: async (input) => {
      const { mouse, keyboard } = page;
      if (input.kind === 'move' || input.kind === 'drag') await mouse.move(input.x, input.y);
      else if (input.kind === 'down') { await mouse.move(input.x, input.y); await mouse.down({ button: input.button, clickCount: input.count }); }
      else if (input.kind === 'up') await mouse.up({ button: input.button, clickCount: input.count });
      else if (input.kind === 'wheel') { await mouse.move(input.x, input.y); await mouse.wheel(input.dx, input.dy); }
      else if (input.kind === 'text') await keyboard.insertText(input.text);
      else if (input.kind === 'key') await keyboard.press(input.key.replace(/\bcmd\b/i, 'Meta').replace(/\bctrl\b/i, 'Control').replace(/\bshift\b/i, 'Shift').replace(/\balt\b/i, 'Alt'));
    },
  };
}
