'use client';

import { useEffect, useState } from 'react';
import { draftOf, saveDraft } from './kept';

/**
 * Keeps what is typed in one box, and the names of what was attached to it, for a day. Loaded after the first paint, so the
 * server and the phone agree. The names are shown back as "attach them again": the files themselves are not kept.
 */
export function useDraft(scope: string, text: string, setText: (value: string) => void, names: readonly string[]): { kept: string[]; forget: () => void } {
  const [ready, setReady] = useState(false);
  const [kept, setKept] = useState<string[]>([]);
  useEffect(() => {
    const draft = draftOf(scope);
    if (draft) {
      setText(draft.text);
      setKept(draft.names);
    }
    setReady(true);
    // Only the first load: the box is the person's from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useEffect(() => {
    if (names.length) setKept([]);
  }, [names]);
  useEffect(() => {
    if (ready) saveDraft(scope, { text, names: names.length ? [...names] : kept });
  }, [ready, scope, text, names, kept]);
  return { kept, forget: () => { setKept([]); saveDraft(scope, { text: '', names: [] }); } };
}
