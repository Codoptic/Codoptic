'use client';

import { CodopticWorkbench } from '../page';
import { StartPage } from '@/components/costudio/screens/StartPage';

export default function CostudioRoute() {
  return (
    <CodopticWorkbench routeMode="costudio">
      <StartPage />
    </CodopticWorkbench>
  );
}
