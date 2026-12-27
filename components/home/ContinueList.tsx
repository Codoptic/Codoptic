'use client';

import Link from 'next/link';
import { CircleAlert, CircleCheck, CircleX, LoaderCircle, Moon, type LucideIcon } from 'lucide-react';
import { useConversationStates, type ConversationState } from '@/lib/code-space/client/conversationStates';

const SHOWN = 6;

/** What a person has to know at a glance. Each state is a word and an icon, never a colour alone. */
export function standing(state: ConversationState['state'], needsLook?: boolean): { word: string; icon: LucideIcon; tone: string; spin?: boolean } {
  if (state === 'waiting') return { word: 'Needs you', icon: CircleAlert, tone: 'text-warn' };
  if (state === 'working' || state === 'queued') return { word: 'Working', icon: LoaderCircle, tone: 'text-accent', spin: true };
  if (state === 'asleep') return { word: 'Asleep', icon: Moon, tone: 'text-ink-400' };
  if (state === 'done' && needsLook) return { word: 'Check result', icon: CircleAlert, tone: 'text-warn' };
  if (state === 'done') return { word: 'Done', icon: CircleCheck, tone: 'text-accent-cool' };
  if (state === 'stopped') return { word: 'Stopped', icon: CircleX, tone: 'text-ink-400' };
  return { word: state === 'blocked' ? 'Blocked' : state === 'failed' ? 'Failed' : 'Cut off', icon: CircleX, tone: 'text-danger' };
}

/** The sessions to go back to: those that need an answer first, then what is working, then the newest. */
export function toContinue(states: readonly ConversationState[]): ConversationState[] {
  const rank = (item: ConversationState) => (item.state === 'waiting' ? 0 : item.state === 'working' || item.state === 'queued' ? 1 : 2);
  return states.filter((item) => !item.archived && !item.startedBy && !item.folderGone).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt).slice(0, SHOWN);
}

const when = (at: number) => new Date(at).toLocaleString('en-AU', Date.now() - at < 20 * 3_600_000 ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short' });

/** On the first page: the work that is under way, one click from where it stands. Nothing is drawn before there is any. */
export function ContinueList() {
  const { states } = useConversationStates();
  const rows = toContinue(states);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="continue" className="mx-auto max-w-5xl px-4 pb-20 sm:px-6">
      <h2 id="continue" className="mb-2 text-base font-semibold text-ink-100">Pick up where you left off</h2>
      <ul className="divide-y divide-ink-700 border-y border-ink-700">
        {rows.map((item) => {
          const { word, icon: Icon, tone, spin } = standing(item.state, item.needsLook);
          return (
            <li key={item.sessionId}>
              <Link href={`/code?session=${encodeURIComponent(item.sessionId)}`} className="flex min-h-12 items-center gap-3 rounded-md px-2 py-2 hover:bg-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <span className={`flex w-28 shrink-0 items-center gap-2 text-[13px] font-medium ${tone}`}><Icon size={16} aria-hidden className={spin ? 'motion-safe:animate-spin' : ''} />{word}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-ink-100">{item.title}</span>
                <span className="hidden max-w-[16rem] truncate text-[13px] text-ink-400 sm:block">{item.projectName}</span>
                <span className="shrink-0 text-[13px] tabular-nums text-ink-400">{when(item.updatedAt)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
