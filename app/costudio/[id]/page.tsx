'use client';

import { use } from 'react';
import { CodopticWorkbench } from '../../page';
import { Editor } from '@/components/costudio/screens/Editor';

export default function CostudioFilmRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <CodopticWorkbench routeMode="costudio">
      <Editor id={id} />
    </CodopticWorkbench>
  );
}
