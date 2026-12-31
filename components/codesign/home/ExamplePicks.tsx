'use client';

import { CardPicture } from './CardPicture';
import { EXAMPLES, examplePictureUrl, kindChoice } from './homeModel';

/**
 * Examples with a small picture of what each makes. Choosing one fills the box and its kind; nothing is started. A whole board is
 * shown for each, except a web page, which is a long page: its top (the menu and the first screen) is what the picture shows.
 */
export function ExamplePicks({ onPick }: { onPick: (text: string, kind: string) => void }) {
  return (
    <section aria-labelledby="examples-heading" className="grid gap-3">
      <h2 id="examples-heading" className="text-base font-semibold text-ink-100">Or start from an example</h2>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {EXAMPLES.map((e) => {
          const picture = examplePictureUrl(e.kind);
          return (
            <li key={e.text}>
              <button
                type="button"
                onClick={() => onPick(e.text, e.kind)}
                aria-label={`${kindChoice(e.kind).label}: ${e.text}`}
                className="grid h-full w-full content-start gap-2 overflow-hidden rounded-xl border border-ink-800 bg-ink-900 text-left hover:border-ink-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <CardPicture src={picture ?? ''} boards={picture ? 1 : 0} title={kindChoice(e.kind).label} fit={e.kind === 'web' ? 'cover' : 'contain'} />
                <span className="grid gap-1 px-3 pb-3">
                  <span className="text-xs uppercase tracking-wide text-ink-400">{kindChoice(e.kind).label}</span>
                  <span className="line-clamp-3 text-sm leading-5 text-ink-200">{e.text}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
