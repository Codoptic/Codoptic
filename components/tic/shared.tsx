'use client';

import type { ReactNode } from 'react';
import type { TicAction } from '@/lib/tic/api';
import type { TicReply } from './useTic';
import type { TicProfile, TicSettings } from '@/lib/tic/types';
import type { TicView } from '@/lib/tic/service';

export type Act = (action: TicAction) => Promise<TicReply>;

export interface PanelProps {
  view: TicView;
  tic: TicProfile;
  live: boolean;
  act: Act;
}

export type { TicSettings };

/** A quiet line for an empty list: what to do next, with an example. */
export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl border border-dashed border-ink-600 p-4 text-[15px] leading-6 text-ink-300">{children}</p>;
}

/** A list heading, the same in every panel. */
export function Heading({ id, children }: { id: string; children: ReactNode }) {
  return <h3 id={id} className="text-[15px] font-semibold text-ink-100">{children}</h3>;
}
