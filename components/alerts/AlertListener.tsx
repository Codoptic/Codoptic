'use client';

import { installRenewedAccess, renewAccess } from '@/lib/client/renewAccess';
import { useEffect } from 'react';
import type { AlertNotice } from '@/lib/alerts/service';

const MARK = '● ';
/** Sent by the Settings page when the person has just answered the browser's permission question. */
export const PERMISSION_EVENT = 'codoptic:notification-permission';
/** Sent when the live connection to the server drops, or comes back: `detail.paused` is true while alerts cannot arrive. */
export const ALERT_LINK_EVENT = 'codoptic:alert-link';
const reportLink = (paused: boolean) => window.dispatchEvent(new CustomEvent(ALERT_LINK_EVENT, { detail: { paused } }));

const mayNotify = () => 'Notification' in window && Notification.permission === 'granted';

// On every page, and before any of them sends a request.
if (typeof window !== 'undefined') installRenewedAccess();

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
    let retry: ReturnType<typeof setTimeout> | undefined;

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
      source.onopen = () => reportLink(false);
      source.onmessage = (event) => {
        const notice = JSON.parse(event.data as string) as AlertNotice;
        channel.postMessage('alert');
        mark();
        show(notice);
      };
      // The browser reconnects by itself except when it was refused, which is what a restarted server does.
      source.onerror = () => {
        reportLink(true);
        if (source?.readyState !== EventSource.CLOSED) return;
        clearTimeout(retry);
        retry = setTimeout(() => void renewAccess().then(() => !leaving.signal.aborted && connect()), 5_000);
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
      clearTimeout(retry);
      source?.close();
      channel.close();
      document.removeEventListener('visibilitychange', unmark);
      window.removeEventListener(PERMISSION_EVENT, onPermission);
    };
  }, []);
  return null;
}
