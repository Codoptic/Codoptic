/**
 * The side panels, in tab order. To add one: write a component that takes PanelProps in its own file here, then add one line
 * to PANELS. The shell renders the tab, the icon and the panel; nothing else needs to change.
 */
import { History, MessageSquare, MessageSquareQuote, CheckCircle2, Layers, Palette, Search, Send, SlidersHorizontal, Upload } from 'lucide-react';
import type { PanelDef } from './types';
import { ChatTab } from './ChatTab';
import { ChecksTab } from './ChecksTab';
import { HandoffTab } from './HandoffTab';
import { ImportTab } from './ImportTab';
import { PropertiesTab } from '@/components/codesign/panels/PropertiesTab';
import { TokensTab } from '@/components/codesign/panels/TokensTab';
import { LayersTab } from '@/components/codesign/panels/LayersTab';
import { HistoryTab } from '@/components/codesign/panels/HistoryTab';
import { CommentsTab } from '@/components/codesign/panels/CommentsTab';
import { FindTab } from '@/components/codesign/panels/FindTab';

export const PANELS: PanelDef[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, component: ChatTab, primary: true, sheet: true },
  { id: 'properties', label: 'Properties', icon: SlidersHorizontal, component: PropertiesTab, primary: true, sheet: true },
  { id: 'tokens', label: 'Tokens', icon: Palette, component: TokensTab, primary: true },
  { id: 'layers', label: 'Layers', icon: Layers, component: LayersTab, primary: true, sheet: true },
  { id: 'history', label: 'History', icon: History, component: HistoryTab, primary: true },
  { id: 'comments', label: 'Comments', icon: MessageSquareQuote, component: CommentsTab, sheet: true },
  { id: 'find', label: 'Find', icon: Search, component: FindTab },
  { id: 'checks', label: 'Checks', icon: CheckCircle2, component: ChecksTab },
  { id: 'handoff', label: 'Hand to Code', icon: Send, component: HandoffTab },
  { id: 'system', label: 'Import', icon: Upload, component: ImportTab },
];
