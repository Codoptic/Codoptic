'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import { sharedDesignList } from '../client/designList';
import { designCommands, type DesignCommandInput } from './designCommands';

const REFRESH_MS = 30000;

/**
 * Adds the designs to Cmd+K. The palette reads its sources on each open, so this keeps a short list up to date while the app is open:
 * it reads the designs when it mounts, when the window comes back, and every half minute.
 */
export function DesignPaletteSource() {
  const router = useRouter();
  const listRef = useRef<DesignCommandInput[]>([]);

  useEffect(() => {
    let live = true;
    const load = () => {
      sharedDesignList()
        .then(({ status, body }) => {
          if (live && status === 200 && 'designs' in body) {
            listRef.current = body.designs.map((d) => ({ id: d.id, title: d.title, boards: d.boards, updatedAt: d.updatedAt }));
          }
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, []);

  useRegisterPaletteCommands(() => designCommands(listRef.current, (href) => router.push(href)));
  return null;
}
