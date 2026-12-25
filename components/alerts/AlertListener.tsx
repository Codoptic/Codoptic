'use client';

import { useEffect } from 'react';
import type { AlertNotice } from '@/lib/alerts/service';

const MARK = '● ';
/** Sent by the Settings page when the person has just answered the browser's permission question. */
export const PERMISSION_EVENT = 'codoptic:notification-permission';

const mayNotify = () => 'Notification' in window && Notification.permission === 'granted';

/**
 * Shows alerts while Codoptic is open: a mark on the tab, and a system notification when the browser allows it. One tab
 * holds the connection and passes each alert on, so many open tabs do not use up the browser's connections.
 */
export function AlertListener() {
  useEffect(() => {
    if (!('EventSource' in window) || !('BroadcastChannel' in window) || !navigator.locks) return;
    const channel = new BroadcastChannel('codoptic:alerts');
    const leaving = new AbortController();
    let source: EventSource | null = null;

    const mark = () => {
      if (document.visibilityState === 'hidden' && !document.title.startsWith(MARK)) document.title = MARK + document.title;
    };
    const unmark = () => {
      if (document.visibilityState === 'visible' && document.title.startsWith(MARK)) document.title = document.title.slice(MARK.length);
    };
    const show = (notice: AlertNotice) => {
      if (!mayNotify()) return;
      const notification = new Notification(notice.title, { body: notice.text });
      notification.onclick = () => {
        window.focus();
        window.location.assign('/runs');
      };
    };
    const connect = () => {
      source?.close();
      source = new EventSource(`/api/alerts/stream?notify=${mayNotify() ? 1 : 0}`);
      source.onmessage = (event) => {
        const notice = JSON.parse(event.data as string) as AlertNotice;
        channel.postMessage('alert');
        mark();
        show(notice);
      };
    };
    const onPermission = () => {
      channel.postMessage('permission');
      if (source) connect();
    };

    channel.onmessage = (event) => {
      if (event.data === 'permission') {
        if (source) connect();
      } else mark();
    };
    document.addEventListener('visibilitychange', unmark);
    window.addEventListener(PERMISSION_EVENT, onPermission);
    // Held for as long as this page is open; the next tab in line takes over when it closes.
    void navigator.locks
      .request('codoptic:alerts', { signal: leaving.signal }, () => {
        connect();
        return new Promise<void>((resolve) => leaving.signal.addEventListener('abort', () => resolve(), { once: true }));
      })
      .catch(() => undefined);

    return () => {
      leaving.abort();
      source?.close();
      channel.close();
      document.removeEventListener('visibilitychange', unmark);
      window.removeEventListener(PERMISSION_EVENT, onPermission);
    };
  }, []);
  return null;
}
