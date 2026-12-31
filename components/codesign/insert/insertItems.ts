/**
 * The items of the Insert menu: one list of groups, each insert with its key. Pure, so the grouping and keys are tested
 * without a browser. The editor passes in what each insert does.
 */
import type { MenuItem } from '@/components/ui/Menu';
import { ChartColumn, ChartLine, ChartPie, Image as ImageIcon, Shapes, Slash, Square, Circle as CircleIcon, ArrowRight, Table2, Type, Smile } from 'lucide-react';

export type ChartKind = 'bars' | 'line' | 'donut';

export interface InsertHandlers {
  text: () => void;
  rectangle: () => void;
  circle: () => void;
  line: () => void;
  arrow: () => void;
  picture: () => void;
  icon: () => void;
  chart: (kind: ChartKind) => void;
  table: () => void;
}

/** The menu's groups, in order. A shape or a chart is a group of its own that opens a short list. */
export function insertMenuItems(h: InsertHandlers): MenuItem[] {
  return [
    { id: 'ins-text', label: 'Text', shortcut: 'T', icon: Type, onSelect: h.text },
    {
      id: 'ins-shape', label: 'Shape', icon: Shapes, separated: true, items: [
        { id: 'ins-rectangle', label: 'Rectangle', shortcut: 'R', icon: Square, onSelect: h.rectangle },
        { id: 'ins-circle', label: 'Circle', shortcut: 'O', icon: CircleIcon, onSelect: h.circle },
        { id: 'ins-line', label: 'Line', shortcut: 'L', icon: Slash, onSelect: h.line },
        { id: 'ins-arrow', label: 'Arrow', shortcut: 'A', icon: ArrowRight, onSelect: h.arrow },
      ],
    },
    { id: 'ins-picture', label: 'Picture', shortcut: 'P', icon: ImageIcon, separated: true, onSelect: h.picture },
    { id: 'ins-icon', label: 'Icon', shortcut: 'I', icon: Smile, onSelect: h.icon },
    {
      id: 'ins-chart', label: 'Chart', icon: ChartColumn, separated: true, items: [
        { id: 'ins-chart-bars', label: 'Bars', shortcut: 'B', icon: ChartColumn, onSelect: () => h.chart('bars') },
        { id: 'ins-chart-line', label: 'Line', shortcut: 'N', icon: ChartLine, onSelect: () => h.chart('line') },
        { id: 'ins-chart-donut', label: 'Donut', shortcut: 'D', icon: ChartPie, onSelect: () => h.chart('donut') },
      ],
    },
    { id: 'ins-table', label: 'Table', shortcut: 'G', icon: Table2, separated: true, onSelect: h.table },
  ];
}
