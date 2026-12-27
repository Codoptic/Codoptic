import { notFound } from 'next/navigation';
import { ReportView } from '@/components/research/ReportView';
import { loadRecord } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const record = await loadRecord(id);
  if (!record) notFound();
  return (
    <main className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <ReportView initial={record} />
    </main>
  );
}
