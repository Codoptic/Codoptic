import type { TicCard } from '@/lib/tic/types';

/**
 * Small cards under a reply: one plain line and one button that opens a page in Codoptic (connect an app, sign in again). The ink
 * scale runs from the page (950) to the text (100): written the other way round, the cards were white on white.
 */
export function TicCards({ cards }: { cards: TicCard[] }) {
  return (
    <div className="mt-2 flex w-full max-w-[86%] flex-col gap-2">
      {cards.map((card) => (
        <div key={`${card.href}:${card.title}`} className="rounded-xl border border-ink-600 bg-ink-900 p-3">
          <p className="text-[15px] font-medium leading-6 text-ink-100">{card.title}</p>
          <p className="mt-1 text-[13px] leading-5 text-ink-300">{card.text}</p>
          <a href={card.href} className="mt-2 inline-flex min-h-11 items-center justify-center rounded-full bg-accent px-4 text-[14px] font-medium text-on-accent hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            {card.button}
          </a>
        </div>
      ))}
    </div>
  );
}
