'use client';

import { Fragment } from 'react';
import { Dialog } from '@/components/ui';
import { KEY_GROUPS } from './keysHelp';

/** The list of keys, opened with a question mark. It reads from the same table the tests check against the editor. */
export function HelpSheet({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keys" description="What each key does on the board." onClose={onClose} width={560}>
      <div className="grid gap-5">
        {KEY_GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-400">{group.title}</h3>
            <dl className="grid grid-cols-[max-content_1fr] items-baseline gap-x-6 gap-y-2 text-sm">
              {group.rows.map(([keys, text]) => (
                <Fragment key={keys}>
                  <dt className="font-mono text-ink-100">{keys}</dt>
                  <dd className="text-ink-300">{text}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
