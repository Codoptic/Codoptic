/**
 * The side panels, in tab order. To add one: write a component that takes PanelProps in its own file here, then add one line
 * to PANELS. The shell renders the tab, the icon and the panel; nothing else needs to change.
 */
import { MessageSquare, CheckCircle2, Send, SlidersHorizontal, Upload } from 'lucide-react';
import type { PanelDef } from './types';
import { ChatTab } from './ChatTab';
import { ChecksTab } from './ChecksTab';
import { HandoffTab } from './HandoffTab';
import { ImportTab } from './ImportTab';
import { PropertiesTab } from '@/components/codesign/panels/PropertiesTab';

export const PANELS: PanelDef[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, component: ChatTab },
  { id: 'properties', label: 'Properties', icon: SlidersHorizontal, component: PropertiesTab },
  { id: 'checks', label: 'Checks', icon: CheckCircle2, component: ChecksTab },
  { id: 'handoff', label: 'Hand to Code', icon: Send, component: HandoffTab },
  { id: 'system', label: 'Import', icon: Upload, component: ImportTab },
];
