/**
 * Sample content for tests and the gallery only. Every name, number and place is invented. Layouts never hold words of
 * their own: the words always come from the caller, and these samples stand in for the caller.
 */
import { capacityAt, MAX_STEPS } from '../scale';
import type { Content, Layout, SlotSpec, TextSlot } from '../types';

export type Variant = 'short' | 'typical' | 'limit' | 'over1' | 'over2';

/** A typical line for each slot name used by any layout. Invented. */
const TYPICAL: Record<string, string> = {
  kicker: 'Seed round, spring session',
  title: 'Sensors that tell growers when the soil is dry',
  subtitle: 'An invented company presents its plan for the coming year to its partners',
  meta: 'Presented by Lark Hollow, 12 March',
  index: '02',
  lead: 'What the team tried first, what it learned, and what it will build next.',
  statement: 'Small growers lose more water to guesswork than to drought.',
  source: 'Internal figures, invented for this sample',
  takeaway: 'Repeat orders rose faster than new customers joined the service.',
  note: 'Figures are for the trial season only, from six fictional farms in one valley.',
  left_heading: 'Build it in house',
  right_heading: 'Buy a ready kit',
  thanks: 'Thank you',
  ask: 'We are raising 1.5 million to put sensors on 300 more farms.',
  contact: 'hello@example.test',
  attribution: 'Mira Calder',
  role: 'Operations lead, invented',
  quote: 'We stopped guessing when to water, and the crop told us the difference within a month.',
  body: 'The team spends two weeks each quarter with growers, then turns what it hears into one small change to the product. Each change is tested on a few sites before it goes to all of them.',
  description: 'A short plain description of what the thing does for the person reading it.',
  footer: 'Invented sample footer',
  period: 'January to March',
  heading: 'What changed this quarter',
  label: 'Quarterly review',
  name: 'Harper Lynd',
  role_name: 'Field lead',
  price_note: 'All prices include tax at the standard rate.',
  rule_note: 'Remember to bring the form.',
  item: 'Water saved per acre',
  result: 'Ready for the next step',
  point: 'Clear next step for the partner to take',
  event: 'Open evening at the mill',
  date: 'Friday 12 June',
  venue: 'Old Mill Hall, 14 Quarry Lane',
  time: 'Doors 7pm, music 8pm',
  price: '$25',
  cta: 'Book a visit',
  headline: 'Walks that fit your day',
  tagline: 'Insured walkers who arrive on time.',
  product: 'Ember Roast',
  flavour: 'Cocoa, dried orange, warm spice',
  offer: 'Free delivery this week',
  button: 'Shop now',
  question: 'Is the trial free for a month?',
  answer: 'Yes. Cancel any time before the first invoice.',
  verse: 'Steady hands, and a clear sky',
  greeting: 'Good morning, Kit',
  current: 'Unlock the bike to begin',
  destination: 'Harbour Square',
  stat: 'Kilometres today',
  cell: 'Ready',
  subject: 'Trail map, eastern loop',
  school: 'Ashgrove Safety Course',
  achievement: 'has successfully completed the course',
  date_issued: '4 May',
  signatory: 'Priya Nair',
  signatory_role: 'Course lead',
  organisation: 'Ashgrove Training',
  period_label: 'Period covered',
  highlight: 'Arrears fell for the third quarter in a row',
  section: 'Deposits',
  metric: 'Deposits grew',
  commentary: 'Growth came from term deposits and the new savings product.',
  brand: 'Kestrel Print',
  heading_small: 'Business cards',
  product_name: 'Standard card',
  sub: 'Matt finish, both sides',
  tab: 'Tickets',
  chip: 'Live now',
  alert: 'Stock below threshold at 3 sites',
  summary: 'Dispatches are on track for the day.',
  caption: 'Updated a minute ago',
};

const FILLER = 'with steady progress across every region and a clear plan for the months ahead'.split(' ');

/** Stretches `s` with filler words, then cuts at a word boundary so it is at most `n` characters. */
export function growTo(s: string, n: number): string {
  let out = s;
  let i = 0;
  while (out.length < n) out = `${out} ${FILLER[i++ % FILLER.length]}`;
  if (out.length <= n) return out;
  const cut = out.slice(0, n);
  // Prefer the end of a sentence, then a comma, then a word, so the sample never stops mid-thought.
  const sentence = cut.lastIndexOf('. ');
  if (sentence > n * 0.5) return cut.slice(0, sentence + 1);
  const at = cut.lastIndexOf(' ');
  return (at > n * 0.5 ? cut.slice(0, at) : cut).replace(/[ ,;:]+$/, '');
}

function textFor(slot: TextSlot | { name: string; max: number }, variant: Variant): string {
  const typical = TYPICAL[slot.name] ?? `Invented ${slot.name.replace(/_/g, ' ')} for the sample`;
  switch (variant) {
    case 'short': return growTo(typical, Math.max(4, Math.round(slot.max * 0.3)));
    case 'typical': return typical.length <= slot.max ? typical : growTo(typical, slot.max);
    case 'limit': return growTo(typical, slot.max);
    case 'over1': return growTo(typical, capacityAt(slot.max, 1));
    case 'over2': return growTo(typical, capacityAt(slot.max, MAX_STEPS));
  }
}

const NUMBERS: Record<string, Array<{ value: string; label: string }>> = {
  figure: [{ value: '14', label: 'paying farms' }],
  features: [{ value: 'Live moisture', label: 'A reading every twenty minutes, on the phone.' }, { value: 'Clear alerts', label: 'A message when a field needs water, and why.' }, { value: 'Simple setup', label: 'One sensor per block, fitted in an hour.' }],
  kpis: [{ value: '1,240', label: 'sensors live' }, { value: '96%', label: 'readings on time' }, { value: '38', label: 'trial sites' }, { value: '4.6', label: 'average rating' }],
  rows: [{ value: '$12', label: 'Seedling tray' }, { value: '$18', label: 'Herb bundle' }, { value: '$24', label: 'Salad mix' }, { value: '$31', label: 'Family box' }, { value: '$9', label: 'Wild rice' }],
  left_rows: [{ value: '$6', label: 'Espresso' }, { value: '$7', label: 'Flat white' }, { value: '$8', label: 'Cocoa' }],
  right_rows: [{ value: '$5', label: 'Lemon tart' }, { value: '$9', label: 'Seed loaf' }, { value: '$11', label: 'Fruit cake' }],
  questions: [{ value: 'Who can join the trial?', label: 'Any grower with a field of at least one acre.' }, { value: 'Do I need a contract?', label: 'No. Each month is billed on its own.' }, { value: 'Is my data shared?', label: 'Only with you, unless you invite a partner.' }],
  figures: [{ value: '2.4m', label: 'raised to date' }, { value: '38', label: 'trial sites' }, { value: '91%', label: 'kept after a year' }],
  steps: [{ value: 'Mar', label: 'Pilot in six valleys' }, { value: 'Jun', label: 'First paid contracts' }, { value: 'Sep', label: 'Field team of five' }, { value: 'Dec', label: 'Second product line' }],
  people: [{ value: 'Harper Lynd', label: 'Chief executive' }, { value: 'Noor Ellery', label: 'Head of field work' }, { value: 'Tom Adair', label: 'Engineering lead' }],
};

const ITEMS: Record<string, string[]> = {
  left_points: ['Full control of the design', 'Slower to start, cheaper to run', 'Needs two engineers for a year'],
  right_points: ['Working on day one', 'Less control over the detail', 'Fixed monthly cost per site'],
  points: ['Sensors read every twenty minutes', 'Alerts reach the phone in seconds', 'Data stays on the farm'],
  steps: ['Fit a sensor in each block', 'Read the moisture on the app', 'Water only where it is dry'],
  next: ['Sign the pilot agreement', 'Choose three sites this month', 'Meet the field team in April'],
  items: ['Sensors installed', 'Calls answered', 'Invoices paid', 'Visits booked'],
  bullets: ['A clear first step', 'Real numbers from the trial', 'A date to decide by'],
  tabs: ['Home', 'Visits', 'Account', 'Help'],
  alerts: ['Stock below threshold at three sites', 'Two sensors reported no reading today', 'One invoice is past its due date'],
  features: ['Live moisture', 'Clear alerts', 'Simple setup', 'Shared reports'],
};

function listFor(slot: { name: string; items: [number, number]; max: number }, variant: Variant): string[] {
  const [lo, hi] = slot.items;
  const count = variant === 'short' ? lo : variant === 'limit' || variant === 'over1' || variant === 'over2' ? hi : Math.min(hi, Math.max(lo, 3));
  const source = ITEMS[slot.name] ?? Array.from({ length: hi }, (_, i) => `Invented point ${i + 1} for the sample`);
  const base = Array.from({ length: count }, (_, i) => source[i % source.length]!);
  if (variant === 'typical' || variant === 'short') return base.map((s) => (s.length <= slot.max ? s : growTo(s, slot.max)));
  const target = variant === 'limit' ? slot.max : variant === 'over1' ? capacityAt(slot.max, 1) : capacityAt(slot.max, MAX_STEPS);
  return base.map((s) => growTo(s, target));
}

function figuresFor(slot: { name: string; items?: [number, number]; max: number; labelMax: number }, variant: Variant): unknown {
  const source = NUMBERS[slot.name] ?? [{ value: '7', label: 'invented figure' }];
  const count = slot.items ? (variant === 'short' ? slot.items[0] : Math.min(slot.items[1], Math.max(slot.items[0], source.length))) : 1;
  const pick = Array.from({ length: count }, (_, i) => source[i % source.length]!);
  const grow = (v: string) => {
    const target = variant === 'limit' ? slot.max : variant === 'over1' ? capacityAt(slot.max, 1) : variant === 'over2' ? capacityAt(slot.max, MAX_STEPS) : v.length;
    return target > v.length ? growTo(v, target) : v;
  };
  const figures = pick.map((f) => ({ value: grow(f.value), label: f.label.length > slot.labelMax ? growTo(f.label, slot.labelMax) : f.label }));
  return slot.items ? figures : figures[0];
}

const CHART = {
  bars: { kind: 'bars' as const, labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'], values: [12, 18, 15, 24, 29, 33], unit: '' },
  line: { kind: 'line' as const, labels: ['Q1', 'Q2', 'Q3', 'Q4'], values: [4, 7, 6, 11], unit: '' },
  donut: { kind: 'donut' as const, labels: ['Dairy', 'Bakery', 'Produce'], values: [45, 35, 20], unit: '%' },
};

const TABLE = {
  columns: ['Item', 'Unit price', 'Quantity', 'Total'],
  rows: [
    ['Business card', '$42', '500', '$210'],
    ['Flyer, A5', '$88', '1000', '$176'],
    ['Banner, 3m', '$65', '2', '$130'],
    ['Sticker sheet', '$12', '10', '$120'],
  ],
};

function chartFor(slot: { name: string; points: [number, number] }, variant: Variant): unknown {
  const key = slot.name === 'donut' ? 'donut' : slot.name.includes('line') ? 'line' : 'bars';
  const base = CHART[key];
  const n = variant === 'short' ? slot.points[0] : slot.points[1];
  const labels = Array.from({ length: n }, (_, i) => base.labels[i % base.labels.length]! + (i >= base.labels.length ? ` ${i}` : ''));
  const values = Array.from({ length: n }, (_, i) => base.values[i % base.values.length]!);
  return { kind: base.kind, labels, values, unit: base.unit };
}

function tableFor(slot: { name: string; columns: [number, number]; rows: [number, number]; max: number }, variant: Variant): unknown {
  const cols = variant === 'short' ? slot.columns[0] : Math.min(slot.columns[1], TABLE.columns.length);
  const rowsN = variant === 'short' ? slot.rows[0] : Math.min(slot.rows[1], TABLE.rows.length);
  const cell = (s: string) => (variant === 'limit' || variant === 'over1' || variant === 'over2' ? growTo(s, variant === 'limit' ? slot.max : variant === 'over1' ? capacityAt(slot.max, 1) : capacityAt(slot.max, MAX_STEPS)) : s);
  return {
    columns: TABLE.columns.slice(0, cols),
    rows: TABLE.rows.slice(0, rowsN).map((r) => r.slice(0, cols).map(cell)),
  };
}

export const SAMPLE_PICTURE = { asset: 'sample-picture', alt: 'An invented picture of a field at dusk' };

/** Content for every slot of a layout, at one length. Optional slots are included only when `withOptional` is set. */
export function sampleContent(layout: Layout, variant: Variant = 'typical', withOptional = true, withPicture = true): Content {
  const out: Content = {};
  for (const slot of layout.slots as SlotSpec[]) {
    if (!slot.required && !withOptional) continue;
    if (slot.kind === 'picture') {
      if (withPicture) out[slot.name] = SAMPLE_PICTURE;
      continue;
    }
    if (slot.kind === 'text') out[slot.name] = textFor(slot, variant);
    else if (slot.kind === 'list') out[slot.name] = listFor(slot, variant);
    else if (slot.kind === 'figure') out[slot.name] = figuresFor(slot, variant);
    else if (slot.kind === 'chart') out[slot.name] = chartFor(slot, variant);
    else if (slot.kind === 'table') out[slot.name] = tableFor(slot, variant);
  }
  return out;
}
