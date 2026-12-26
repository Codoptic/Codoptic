'use client';

import { useEffect, useState } from 'react';

/**
 * A shortcut written as Ctrl+… shows ⌘ on a Mac. It starts as Ctrl so the server render and the first paint agree.
 */
export function useShortcutLabel(shortcut: string | undefined): string | undefined {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad|iPod/.test(navigator.platform)), []);
  return shortcut && mac ? shortcut.replace(/^Ctrl/, '⌘') : shortcut;
}
