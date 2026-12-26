import { nameOf } from '@/lib/browser-bridge/paths';
import type { BrowserDriver, TabBrief } from '@/lib/browser-bridge/types';
import type { Source } from './hub';
import type { Frame } from './types';

/** A tab in the person's browser, live. */
export function tabSource(driver: BrowserDriver, tab: TabBrief, kind: 'browser' | 'tests' = 'browser'): Source {
  const base = { id: `${driver.browser}:${tab.tabId}`, kind, where: nameOf(driver.browser), title: tab.title, url: tab.url };
  if (!driver.onTab) return { ...base, usable: false, revealable: false, note: 'Safari gives no picture of its pages. Watch it in Safari itself, or let the agent use Chrome.' };
  const { onTab } = driver;
  return {
    ...base,
    usable: true,
    revealable: true,
    watch: async (onFrame, onGone, onBox) => {
      const off = onTab(tab.tabId, (message) => {
        if (message.event === 'frame') onFrame({ data: String(message.data), width: Number(message.width), height: Number(message.height) } satisfies Frame);
        else if (message.event === 'dialog') onBox?.({ kind: message.kind === 'prompt' ? 'prompt' : message.kind === 'alert' ? 'alert' : 'confirm', message: String(message.message ?? ''), value: String(message.value ?? '') });
        else if (message.event === 'dialogGone') onBox?.(null);
        else if (message.event === 'castGone' || message.event === 'cdpGone') { off(); onGone(); }
      });
      try {
        await driver.call('cast', { tabId: tab.tabId, on: true });
      } catch (error) {
        off();
        throw error;
      }
      return async () => {
        off();
        await driver.call('cast', { tabId: tab.tabId, on: false }).catch(() => undefined);
      };
    },
    input: async (input, together) => {
      await driver.call('person', { tabId: tab.tabId, caret: together && (input.kind === 'text' || input.kind === 'key'), ...input });
    },
    reveal: async () => {
      await driver.call('reveal', { tabId: tab.tabId });
    },
  };
}
