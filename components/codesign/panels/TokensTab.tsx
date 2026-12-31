'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { TokensPanel } from './TokensPanel';

/** The Tokens tab: the design's colours, fonts, sizes and spacing, shown by the tokens panel. */
export function TokensTab({ design, apply }: PanelProps) {
  return <TokensPanel design={design} apply={apply} />;
}
