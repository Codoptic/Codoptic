'use client';

import { Play } from 'lucide-react';
import { Button } from '@/components/ui';
import { GALLERY } from '@/lib/tic/agents/galleryItems';
import { Heading, type Act } from './shared';

/** Six ready agents to start from. Each starts paused: nothing runs, and nothing is sent, until the person resumes it. */
export function AgentGallery({ ticId, live, act }: { ticId: string; live: boolean; act: Act }) {
  const start = async (id: string) => {
    await act({ do: 'agent.example', tic: ticId, id });
  };
  return (
    <section aria-labelledby="agent-gallery" className="space-y-3">
      <Heading id="agent-gallery">Start from an example</Heading>
      <p className="text-[14px] leading-6 text-ink-300">Each one starts paused. It runs and sends nothing until you resume it and agree who it may email.</p>
      <ul className="grid gap-3 sm:grid-cols-2">
        {GALLERY.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-3 rounded-2xl border border-ink-600 p-4">
            <div className="space-y-1">
              <h3 className="text-[15px] font-semibold text-ink-100">{entry.title}</h3>
              <p className="text-[14px] leading-6 text-ink-300">{entry.blurb}</p>
            </div>
            <div className="mt-auto">
              <Button icon={Play} filled className="min-h-11" disabled={!live} title={`Makes ${entry.title} saved and paused. You can change it in words first.`} onClick={() => void start(entry.id)}>Start from this</Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
