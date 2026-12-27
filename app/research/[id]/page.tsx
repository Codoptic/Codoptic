import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { CodopticWorkbench } from '@/app/page';
import { ReportView } from '@/components/research/ReportView';
import { loadRecord } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const record = await loadRecord(id).catch(() => null);
  if (!record) notFound();
  return (
    <CodopticWorkbench routeMode="runs">
      <div className="h-full overflow-y-auto print:h-auto print:overflow-visible">
        <main className="mx-auto w-full max-w-6xl px-4 pb-10 pt-3 sm:px-6">
          <Link href="/runs#research" className="ui-row -ml-1 inline-flex min-h-11 items-center gap-1.5 rounded px-1 text-[13px] text-ink-400 hover:text-ink-100 print:hidden">
            <ArrowLeft size={16} aria-hidden /> All research
          </Link>
          <ReportView initial={record} />
        </main>
      </div>
    </CodopticWorkbench>
  );
}
