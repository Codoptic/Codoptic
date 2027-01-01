'use client';

import { NeedsYouBody } from '@/components/needs/NeedsYouPanel';
import { CodopticWorkbench } from '../page';

/** Needs you as a page: everything waiting for the person, with the answers that are safe to give here. It sits under Runs. */
export default function NeedsYouRoute() {
  return (
    <CodopticWorkbench routeMode="runs">
      <div className="h-full overflow-y-auto bg-ink-950 text-ink-100">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
          <header>
            <h1 className="text-[22px] font-semibold leading-8">Needs you</h1>
            <p className="text-[13px] text-ink-400">Answer what you can here. Anything else opens at the spot where it waits.</p>
          </header>
          <NeedsYouBody />
        </div>
      </div>
    </CodopticWorkbench>
  );
}
