'use client';

import { use } from 'react';
import { CodopticWorkbench } from '../../page';
import { CodesignEditor } from '@/components/codesign/editor/CodesignEditor';

export default function CodesignDesignRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <CodopticWorkbench routeMode="design">
      <CodesignEditor id={id} />
    </CodopticWorkbench>
  );
}
