'use client';

import { CodopticWorkbench } from '../page';
import { CodesignHome } from '@/components/codesign/home/CodesignHome';

export default function CodesignRoute() {
  return (
    <CodopticWorkbench routeMode="design">
      <CodesignHome />
    </CodopticWorkbench>
  );
}
