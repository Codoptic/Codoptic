/**
 * A chart drawn in a design, written as PowerPoint's own chart so a person can edit its numbers, labels and colours there.
 * The values keep the source's units: a currency unit becomes a number format ($7,200), a percent sign a percent, and any
 * other unit a suffix. A single series has no legend; a ring shows its category names on the arcs.
 */
import type PptxGenJS from 'pptxgenjs';
import { resolveColour, toHex } from '../checks/colour';
import type { ChartSpec, Design } from '../types';

/** The number format for a unit: "$" and other one-character signs go before the digits, "%" after them, other units after a space. */
export function chartFormatCode(unit?: string): string {
  if (!unit) return '#,##0';
  if (unit === '%') return '#,##0"%"';
  if (unit.length === 1) return `"${unit}"#,##0`;
  return `#,##0" ${unit.replace(/"/g, '')}"`;
}

/** The hex colours for a chart's series or points, read from the design's tokens. */
export function chartHexes(spec: ChartSpec, design: Design): string[] {
  return spec.colours.map((c) => {
    const rgb = resolveColour(c, design.tokens);
    return rgb ? toHex(rgb).slice(1) : '000000';
  });
}

export interface NativeChartStyle {
  fontFace: string;
  /** Points. */
  fontSize: number;
  ink: string;
  muted: string;
}

/** Adds a native chart to the slide, filling the box given in inches. */
export function addNativeChart(
  pptx: PptxGenJS,
  slide: PptxGenJS.Slide,
  spec: ChartSpec,
  pos: { x: number; y: number; w: number; h: number },
  design: Design,
  style: NativeChartStyle,
): void {
  const colours = chartHexes(spec, design);
  const format = chartFormatCode(spec.unit);
  const data = spec.series.map((s) => ({ name: s.name, labels: spec.labels, values: s.values }));
  const common = {
    ...pos,
    chartColors: colours,
    showValue: true,
    dataLabelFormatCode: format,
    dataLabelFontFace: style.fontFace,
    dataLabelFontSize: style.fontSize,
    dataLabelColor: style.ink,
    catAxisLabelFontFace: style.fontFace,
    catAxisLabelFontSize: style.fontSize,
    catAxisLabelColor: style.muted,
    catAxisLineShow: false,
    valAxisHidden: true,
    valGridLine: { style: 'none' as const },
  };
  if (spec.kind === 'donut') {
    slide.addChart(pptx.ChartType.doughnut, data, {
      ...pos,
      chartColors: colours,
      showValue: true,
      showLabel: false,
      showLegend: false,
      dataLabelFormatCode: format,
      dataLabelFontFace: style.fontFace,
      dataLabelFontSize: style.fontSize,
      dataLabelColor: style.ink,
    });
    return;
  }
  const showLegend = spec.series.length > 1;
  const options = { ...common, showLegend, ...(showLegend ? { legendPos: 'b' as const, legendFontFace: style.fontFace, legendFontSize: style.fontSize, legendColor: style.ink } : {}) };
  if (spec.kind === 'line') {
    slide.addChart(pptx.ChartType.line, data, { ...options, lineSize: 2, lineDataSymbol: 'circle', lineDataSymbolSize: 8, dataLabelPosition: 't' });
    return;
  }
  slide.addChart(pptx.ChartType.bar, data, { ...options, barDir: 'col', barGapWidthPct: 60, dataLabelPosition: 'outEnd' });
}
