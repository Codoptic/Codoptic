'use client';

import { use, Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getDesign } from '@/components/codesign/client/api';
import { assetDataUrls } from '@/components/codesign/present/presentAssets';
import { NotesView } from '@/components/codesign/present/NotesView';
import { PresentStage } from '@/components/codesign/present/PresentStage';
import { presentModeOf } from '@/components/codesign/present/presentModel';
import type { Design } from '@/lib/codesign/types';

/** Presenting runs full screen, outside the app's navigation. Escape returns to the design. `?view=notes` opens the speaker's window. */
function PresentRoute({ id }: { id: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const [design, setDesign] = useState<Design | null>(null);
  const [assets, setAssets] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);

  // The window's title names the product and the design, not a bare word.
  useEffect(() => {
    if (design) document.title = `${design.title} · Codesign`;
  }, [design]);

  useEffect(() => {
    let live = true;
    getDesign(id)
      .then(({ status, body }) => {
        if (!live) return;
        if (status !== 200 || !('design' in body)) {
          setFailed(true);
          return;
        }
        setDesign(body.design);
        void assetDataUrls(id, body.design).then((a) => live && setAssets(a));
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [id]);

  if (failed) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#0b0b0d] p-6 text-center text-[#eceef2]">
        <div className="grid gap-3">
          <p role="alert" className="text-base">This design could not be opened for presenting.</p>
          <button type="button" onClick={() => router.push('/codesign')} className="min-h-11 rounded-lg border border-ink-700 px-4 text-sm">Back to designs</button>
        </div>
      </main>
    );
  }
  if (!design) return <main role="status" className="grid min-h-screen place-items-center bg-[#0b0b0d] text-sm text-[#b9bdc7]">Getting the design ready…</main>;
  if (search.get('view') === 'notes') return <NotesView design={design} assets={assets} />;
  return <PresentStage design={design} mode={presentModeOf(design, search.get('mode') ?? undefined)} assets={assets} onExit={() => router.push(`/codesign/${id}`)} />;
}

export default function CodesignPresentRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <Suspense fallback={null}>
      <PresentRoute id={id} />
    </Suspense>
  );
}
