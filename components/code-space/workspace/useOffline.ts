import { useEffect, useState } from 'react';
import { isOffline } from '@/lib/code-space/client/networkWake';

/** True while Codoptic cannot be reached for want of a network, and false again the moment it returns. */
export function useOffline(): boolean {
  const [offline, setOffline] = useState(() => isOffline());
  useEffect(() => {
    const read = () => setOffline(isOffline());
    window.addEventListener('offline', read);
    window.addEventListener('online', read);
    read();
    return () => {
      window.removeEventListener('offline', read);
      window.removeEventListener('online', read);
    };
  }, []);
  return offline;
}
