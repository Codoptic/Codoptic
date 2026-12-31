/**
 * Adds the charts of a workbook by hand: a chart part, a drawing part, the relationships that join them to the sheet,
 * and the content types. The chart reads its values from the sheet's own cells, so it updates when a person edits them.
 * Rows from the first Total row down are left out of the chart.
 */
import type { DocumentModel, Sheet, SheetChart } from './model';
import { columnLetter } from './columnLetter';
import { themeFor } from './themes';
import { readZip, writeZip, type ZipEntry } from './zip';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CHART_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const DRAWING_TYPE = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isTotal = (cell: unknown) => /^total\b/i.test(String(cell ?? ''));

/** The rows a chart plots: the data rows above the first Total row. Each has its 0-based index in the model. */
export function chartRows(sheet: Sheet): number[] {
  const firstTotal = sheet.rows.findIndex((row) => isTotal(row[0]));
  const end = firstTotal < 0 ? sheet.rows.length : firstTotal;
  return Array.from({ length: end }, (_, i) => i);
}

function strCache(values: string[]): string {
  return `<c:strCache><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')}</c:strCache>`;
}

function numCache(values: (number | undefined)[]): string {
  const pts = values.map((v, i) => (typeof v === 'number' ? `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>` : '')).join('');
  return `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${pts}</c:numCache>`;
}

/** The chart part for one sheet. Every reference names the sheet, quoted, so a space in its name is safe. */
export function chartXml(sheet: Sheet, chart: SheetChart, accent: string, ink: string): string {
  const headerRow = sheet.title ? 2 : 1;
  const firstRow = headerRow + 1;
  const rows = chartRows(sheet);
  const last = firstRow + rows.length - 1;
  const q = `'${sheet.name.replace(/'/g, "''")}'`;
  const labelCol = columnLetter(chart.labels + 1);
  const cats = rows.map((r) => String(sheet.rows[r]?.[chart.labels] ?? ''));
  const title = chart.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr sz="1400" b="1"/></a:pPr><a:r><a:rPr lang="en-AU" sz="1400" b="1"><a:solidFill><a:srgbClr val="${ink}"/></a:solidFill></a:rPr><a:t>${esc(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : '<c:autoTitleDeleted val="1"/>';
  const series = chart.values.map((col, s) => {
    const letter = columnLetter(col + 1);
    const name = String(sheet.columns[col]?.header ?? `Series ${s + 1}`);
    const vals = rows.map((r) => {
      const cell = sheet.rows[r]?.[col];
      return typeof cell === 'number' ? cell : undefined;
    });
    const labels = `<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`;
    const fill = chart.kind === 'bar'
      ? `<c:spPr><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/>`
      : `<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="7"/></c:marker>`;
    return `<c:ser><c:idx val="${s}"/><c:order val="${s}"/>` +
      `<c:tx><c:strRef><c:f>${q}!$${letter}$${headerRow}</c:f>${strCache([name])}</c:strRef></c:tx>` +
      fill + labels +
      `<c:cat><c:strRef><c:f>${q}!$${labelCol}$${firstRow}:$${labelCol}$${last}</c:f>${strCache(cats)}</c:strRef></c:cat>` +
      `<c:val><c:numRef><c:f>${q}!$${letter}$${firstRow}:$${letter}$${last}</c:f>${numCache(vals)}</c:numRef></c:val>` +
      (chart.kind === 'line' ? '<c:smooth val="0"/>' : '') + '</c:ser>';
  }).join('');
  const body = chart.kind === 'bar'
    ? `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="80"/><c:axId val="5001"/><c:axId val="5002"/></c:barChart>`
    : `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/><c:axId val="5001"/><c:axId val="5002"/></c:lineChart>`;
  // The value axis reads in the number format of its column: $8,000, not 8000.
  const axisFormat = { currency: '"$"#,##0', number: '#,##0', percent: '0%' } as Record<string, string>;
  const valueCode = axisFormat[sheet.columns[chart.values[0] ?? 0]?.format ?? ''];
  const valueFmt = valueCode ? `<c:numFmt formatCode="${esc(valueCode)}" sourceLinked="0"/>` : '<c:numFmt formatCode="General" sourceLinked="1"/>';
  const axes = `<c:catAx><c:axId val="5001"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
    `<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${valueFmt}<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="5001"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"><c:roundedCorners val="0"/><c:chart>${title}<c:plotArea><c:layout/>${body}${axes}</c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

/** The drawing that places the chart beside the table, one column past its last column and level with the header. */
export function drawingXml(sheet: Sheet): string {
  // Below the table, one empty row clear of its last row, from column A: never over the header band or the figures.
  const lastRow = (sheet.title ? 1 : 0) + 1 + sheet.rows.length;
  const top = { col: 0, row: lastRow + 1 };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor>` +
    `<xdr:from><xdr:col>${top.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>${top.col + 6}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top.row + 16}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
    `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId1"/></a:graphicData></a:graphic>` +
    `</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;
}

const rels = (items: { id: string; type: string; target: string }[]): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  items.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`).join('') + '</Relationships>';

/** Puts a drawing reference in the sheet XML, before the elements the schema puts after it. */
export function addDrawingRef(sheetXml: string, relId: string): string {
  let xml = sheetXml;
  if (!/xmlns:r=/.test(xml.slice(0, 600))) xml = xml.replace(/<worksheet /, `<worksheet xmlns:r="${REL}" `);
  const drawing = `<drawing r:id="${relId}"/>`;
  const after = ['<legacyDrawing', '<legacyDrawingHF', '<picture', '<oleObjects', '<controls', '<webPublishItems', '<tableParts', '<extLst', '</worksheet>'];
  const at = after.map((tag) => xml.indexOf(tag)).filter((i) => i >= 0).sort((a, b) => a - b)[0];
  if (at === undefined) throw new Error('worksheet has no closing tag');
  return xml.slice(0, at) + drawing + xml.slice(at);
}

/** Adds the charts of every sheet that asks for one. The workbook without charts is returned unchanged. */
export async function addSheetCharts(bytes: Buffer, doc: DocumentModel): Promise<Buffer> {
  const sheets = (doc.sheets ?? []).map((s, i) => ({ sheet: s, index: i })).filter((x) => x.sheet.chart);
  if (sheets.length === 0) return bytes;
  const theme = themeFor(doc.theme);
  const accent = theme.colors.accent.replace('#', '');
  const ink = theme.colors.ink.replace('#', '');
  const entries = await readZip(bytes);
  const get = (path: string) => entries.find((e) => e.path === path);
  const text = (path: string): string => {
    const e = get(path);
    if (!e) throw new Error(`workbook is missing ${path}`);
    return e.data.toString('utf8');
  };
  let types = text('[Content_Types].xml');
  const extra: ZipEntry[] = [];
  for (const [n, { sheet, index }] of sheets.entries()) {
    const k = n + 1;
    const sheetPath = `xl/worksheets/sheet${index + 1}.xml`;
    const relsPath = `xl/worksheets/_rels/sheet${index + 1}.xml.rels`;
    extra.push({ path: `xl/charts/chart${k}.xml`, data: Buffer.from(chartXml(sheet, sheet.chart!, accent, ink), 'utf8') });
    extra.push({ path: `xl/drawings/drawing${k}.xml`, data: Buffer.from(drawingXml(sheet), 'utf8') });
    extra.push({ path: `xl/drawings/_rels/drawing${k}.xml.rels`, data: Buffer.from(rels([{ id: 'rId1', type: `${REL}/chart`, target: `../charts/chart${k}.xml` }]), 'utf8') });
    const existing = get(relsPath);
    const sheetRels = existing ? existing.data.toString('utf8').replace('</Relationships>', `<Relationship Id="rIdDrw${k}" Type="${REL}/drawing" Target="../drawings/drawing${k}.xml"/></Relationships>`) : rels([{ id: `rIdDrw${k}`, type: `${REL}/drawing`, target: `../drawings/drawing${k}.xml` }]);
    if (existing) existing.data = Buffer.from(sheetRels, 'utf8');
    else extra.push({ path: relsPath, data: Buffer.from(sheetRels, 'utf8') });
    const sheetEntry = get(sheetPath);
    if (!sheetEntry) throw new Error(`workbook is missing ${sheetPath}`);
    sheetEntry.data = Buffer.from(addDrawingRef(sheetEntry.data.toString('utf8'), `rIdDrw${k}`), 'utf8');
    types = types.replace('</Types>', `<Override PartName="/xl/charts/chart${k}.xml" ContentType="${CHART_TYPE}"/><Override PartName="/xl/drawings/drawing${k}.xml" ContentType="${DRAWING_TYPE}"/></Types>`);
  }
  const typesEntry = get('[Content_Types].xml');
  if (typesEntry) typesEntry.data = Buffer.from(types, 'utf8');
  return writeZip([...entries, ...extra]);
}
