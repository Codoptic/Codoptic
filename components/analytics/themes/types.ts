import type { ComponentType } from 'react';
import type { UsageReport } from '@/lib/analytics/types';

/** What every theme's stage receives. The numbers always come from `report`; a theme only chooses how to draw them. */
export interface StageProps {
  report: UsageReport;
  dark: boolean;
  /** Reduced motion: the finished picture, drawn at once. */
  reduced: boolean;
  /** A phone: smaller, touch targets of 44 px. */
  phone: boolean;
  /** Index into `report.days` chosen by hover, tap or the keyboard. */
  picked: number | null;
  onPick: (index: number | null) => void;
  /** A small picker preview: the 3D theme draws its 2D fallback instead of loading three.js. */
  preview?: boolean;
  /** Changing this replays the stage's enter animation. */
  replayToken: number;
}

/** How a theme draws the daily bars and the lines by model. Shape and motion only; the numbers and colours are the same. */
export interface ChartStyle {
  /** Corner radius of a bar, in px. */
  barRadius: number;
  /** CSS easing for bars growing when the page changes. */
  barEase: string;
  /** Dash pattern of model lines; [] is solid. */
  lineDash: number[];
  /** A soft glow behind lines (only on dark). */
  lineGlow: boolean;
}

export interface AnalyticsTheme {
  id: string;
  name: string;
  /** Words for the picker's tooltip and the text summary. */
  blurb: string;
  Stage: ComponentType<StageProps>;
  chart: ChartStyle;
}
