'use client';

import { useState } from 'react';

/**
 * The picture at the top of a design card. While the picture is drawn, a quiet board-shaped placeholder shows. A design with no
 * boards, or a picture that fails, shows a simple stand-in with the design's name: never the browser's broken-picture icon.
 */
export function CardPicture({ src, boards, title }: { src: string; boards: number; title: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>(boards === 0 ? 'failed' : 'loading');
  const frame = 'aspect-[16/10] w-full overflow-hidden bg-ink-800';
  return (
    <div className={frame} data-picture={state}>
      {boards > 0 && state !== 'failed' ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          // A picture that arrived before the page came alive never says "loaded" again: three example cards stayed blank (31 Dec 2026).
          ref={(el) => {
            if (el?.complete && state === 'loading') setState(el.naturalWidth > 0 ? 'ready' : 'failed');
          }}
          onLoad={() => setState('ready')}
          onError={() => setState('failed')}
          className={`h-full w-full object-cover object-top transition-opacity ${state === 'ready' ? 'opacity-100' : 'opacity-0'}`}
        />
      ) : null}
      {state === 'loading' ? <span aria-hidden className="block h-full w-full animate-pulse bg-ink-700/40" /> : null}
      {state === 'failed' ? (
        <div role="img" aria-label={`${title}: no picture yet`} className="flex h-full w-full items-center justify-center p-4">
          <span className="line-clamp-2 max-w-full rounded border border-dashed border-ink-600 bg-ink-900 px-3 py-2 text-center text-xs text-ink-400">{title}</span>
        </div>
      ) : null}
    </div>
  );
}
