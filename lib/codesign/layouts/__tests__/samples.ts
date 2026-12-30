/**
 * Sample content for tests and the gallery only. Every name, number, place and price is invented.
 * Layouts never hold words of their own: the words always come from the caller, and these samples stand in for the caller.
 * Samples are whole phrases and whole sentences. They are never cut: when a sample is too long for a slot, a shorter whole
 * phrase is chosen instead, so a filled board always shows the sample exactly as it was written.
 */
import { capacityAt, MAX_STEPS } from '../scale';
import type { Content, Layout, SlotSpec, TextSlot } from '../types';
import { webSample } from './samples-web';
import type { ChartData } from '../types';
import { PAGES_ITEMS, PAGES_NUMBERS, PAGES_POOL, PAGES_TABLES } from './samples-pages';
import { posterSample } from './samples-posters';

export type Variant = 'short' | 'typical' | 'limit' | 'over1' | 'over2';
export type Scenario = 'farm' | 'bakery' | 'festival' | 'savings' | 'bike';
export const SCENARIOS: Scenario[] = ['farm', 'bakery', 'festival', 'savings', 'bike'];

type Pool = Record<string, string>;

const FARM: Pool = {
  kicker: 'Seed round, spring session',
  index: '02',
  title: 'Sensors that tell growers when the soil is dry',
  subtitle: 'An invented company presents its plan for the coming year to its partners.',
  meta: 'Presented by Lark Hollow, 12 March',
  lead: 'What the team tried first, what it learned, and what it will build next.',
  statement: 'Small growers lose more water to guesswork than to drought.',
  source: 'Internal figures, invented for this sample.',
  takeaway: 'Repeat orders rose faster than new customers joined the service.',
  note: 'Figures are for the trial season only, from six fictional farms in one valley.',
  left_heading: 'Build it in house',
  right_heading: 'Buy a ready kit',
  thanks: 'Thank you.',
  ask: 'We are raising 1.5 million to put sensors on 300 more farms.',
  contact: 'hello@example.test',
  attribution: 'Mira Calder',
  role: 'Operations lead',
  quote: 'We stopped guessing when to water, and the crop showed the difference within a month.',
  body: 'The team spends two weeks each quarter with growers, then turns what it hears into one small change to the product. Each change is tested on a few sites before it reaches all of them.',
  description: 'A short, plain description of what the product does for the person reading it.',
  footer: 'Invented sample footer',
  period: 'January to March',
  heading: 'What changed this quarter',
  label: 'Quarterly review',
  name: 'Harper Lynd',
  role_name: 'Field lead',
  price_note: 'All prices include tax at the standard rate.',
  item: 'Water saved per acre',
  result: 'Ready for the next step',
  point: 'Clear next step for the partner to take',
  event: 'Open evening at the mill',
  date: 'Friday 12 June',
  venue: 'Old Mill Hall, 14 Quarry Lane',
  time: 'Doors 7pm, music 8pm',
  price: '$25',
  cta: 'Book a visit',
  headline: 'Sensors that fit your day',
  tagline: 'Installed in an hour, read on your phone.',
  offer: 'Free fitting this month',
  button: 'Start the trial',
  question: 'Is the trial free for a month?',
  answer: 'Yes. Cancel any time before the first invoice.',
  greeting: 'Good morning, Kit',
  current: 'Moisture is fine in six blocks',
  destination: 'Block 4, north paddock',
  stat: 'Litres saved this week',
  cell: 'Ready',
  highlight: 'Water use fell for the third quarter in a row.',
  section: 'Deposits',
  metric: 'Readings grew',
  commentary: 'Growth came from the new fitting service and from repeat orders.',
  brand: 'Lark Hollow',
  heading_small: 'Trial results',
  product_name: 'Field kit',
  sub: 'Battery lasts two seasons',
  tab: 'Fields',
  chip: 'Live now',
  alert: 'Moisture low in block 3',
  summary: 'Every block was read this morning.',
  caption: 'Updated a minute ago',
  verse: 'Steady hands, and a clear sky.',
  signatory: 'Priya Nair',
  signatory_role: 'Trial lead',
  organisation: 'Lark Hollow Field Trials',
  achievement: 'has completed the grower training programme',
  school: 'Field Sensing Course',
  subject: 'North paddock, eastern block',
  date_issued: '4 May',
  period_label: 'Period covered',
  highlight_text: 'Water use fell for the third quarter.',
  question_head: 'Questions growers ask',
  product_line: 'Field kit, 12 sensors',
};

const BAKERY: Pool = {
  kicker: 'Weekend menu',
  title: 'Loaves baked before seven each morning',
  subtitle: 'A small bakery on the river, with sourdough, pastry and coffee from a local roaster.',
  meta: 'Riverside Bakery, open Friday to Sunday',
  lead: 'Every loaf is shaped by hand and rests overnight, so the crust stays crisp until lunch.',
  statement: 'Slow dough tastes of more than time.',
  source: 'Menu prices are invented for this sample.',
  takeaway: 'Weekend orders grew fastest for the sourdough and the seeded loaf.',
  note: 'Gluten-free options are baked on a separate bench.',
  left_heading: 'Breakfast',
  right_heading: 'Afternoon',
  thanks: 'See you on Saturday.',
  ask: 'Pre-order a loaf for Saturday and collect it at the counter.',
  contact: 'orders@example.test',
  attribution: 'Ruth Abbey',
  role: 'Head baker',
  quote: 'We bake what we would eat ourselves, and we sell out most mornings.',
  body: 'The bakery opens at six. Dough is mixed the evening before, folded twice, and shaped at four. Each tray is checked by hand before it reaches the counter.',
  description: 'Fresh bread, pastry and coffee, made in small batches on the river side of town.',
  footer: 'Riverside Bakery, 9 Mill Street',
  period: 'Friday to Sunday',
  heading: 'This weekend',
  label: 'Weekend menu',
  name: 'Ada Morrow',
  role_name: 'Pastry chef',
  price_note: 'Prices include GST.',
  item: 'Seeded country loaf',
  result: 'Sold out by ten',
  point: 'Collect before nine for the best choice',
  event: 'Bread and butter evening',
  date: 'Saturday 14 June',
  venue: 'Riverside Bakery, 9 Mill Street',
  time: 'Doors 5pm, tasting 6pm',
  price: '$6.50',
  cta: 'Pre-order today',
  headline: 'Bread worth the early alarm',
  tagline: 'Baked slowly, sold fresh.',
  offer: 'Two pastries for the price of one',
  button: 'Order for Saturday',
  question: 'Do you sell out on Saturdays?',
  answer: 'Usually by ten. Pre-order to be sure.',
  greeting: 'Good morning, Sam',
  current: 'Tray three is in the oven',
  destination: 'Collect at the counter',
  stat: 'Loaves baked today',
  cell: 'Ready',
  highlight: 'Pre-orders doubled in the last two months.',
  section: 'Bakery',
  metric: 'Loaves sold',
  commentary: 'Sourdough and seeded loaves made most of the growth.',
  brand: 'Riverside Bakery',
  heading_small: 'Bread and pastry',
  product_name: 'Seeded country loaf',
  sub: 'Made with stone-ground flour',
  tab: 'Bread',
  chip: 'Baking now',
  alert: 'Rye is almost sold out',
  summary: 'Trays come out every hour from six.',
  caption: 'Fresh from the oven',
  verse: 'Flour, water, salt, and patience.',
  signatory: 'Ruth Abbey',
  signatory_role: 'Head baker',
  organisation: 'Riverside Bakery',
  achievement: 'has completed the sourdough course',
  school: 'Bread Craft Course',
  subject: 'Seeded country loaf',
  date_issued: '2 June',
  period_label: 'Season covered',
  highlight_text: 'Pre-orders doubled in two months.',
  question_head: 'Questions customers ask',
  product_line: 'Bread, pastry and coffee',
};

const FESTIVAL: Pool = {
  kicker: 'Three nights, one river',
  title: 'Lantern Fair returns to the old wharf',
  subtitle: 'Music, food stalls and a lantern walk along the water, all free to enter.',
  meta: 'Lantern Fair, 19 to 21 September',
  lead: 'Local makers, four stages and a night market by the water, for families and night owls alike.',
  statement: 'One river, three nights, and a crowd that stays until the lanterns go out.',
  source: 'Attendance figures are invented for this sample.',
  takeaway: 'Ticketed late sessions sold out first, and the family day filled by noon.',
  note: 'Gates open at four. Bring a water bottle and a jacket.',
  left_heading: 'Day programme',
  right_heading: 'Night programme',
  thanks: 'See you by the water.',
  ask: 'Volunteer for a shift and get a free entry pass to the night market.',
  contact: 'volunteer@example.test',
  attribution: 'Jonah Pell',
  role: 'Festival director',
  quote: 'It began as a picnic on the wharf, and it still feels like one.',
  body: 'The fair runs three nights. Each stage has its own sound, its own food and its own crowd. Lanterns are made by local schools in the weeks before, and walked down to the water on the last night.',
  description: 'Music, food and lanterns on the old wharf, with a family day and three late nights.',
  footer: 'Lantern Fair, old wharf, Quay Road',
  period: 'Three nights in September',
  heading: 'Stages and times',
  label: 'Festival guide',
  name: 'Lena Osei',
  role_name: 'Stage manager',
  price_note: 'Entry is free. Late stage tickets are extra.',
  item: 'Lantern walk, 8pm',
  result: 'Ticketed late sets sold out',
  point: 'Arrive before six for the lantern walk',
  event: 'Lantern Fair opening night',
  date: 'Friday 19 September',
  venue: 'Old wharf, Quay Road',
  time: 'Gates 4pm, music 6pm',
  price: 'Free',
  cta: 'Get your wristband',
  headline: 'Three nights on the water',
  tagline: 'Free entry, four stages, one river.',
  offer: 'Family day is free all afternoon',
  button: 'See the line-up',
  question: 'Is entry free?',
  answer: 'Yes. Late stage tickets are extra.',
  greeting: 'Good evening, Sol',
  current: 'Stage two starts at seven',
  destination: 'Lantern walk meets at the gate',
  stat: 'Lanterns made by schools',
  cell: 'On',
  highlight: 'Family day sold out its food stalls by noon.',
  section: 'Stages',
  metric: 'Visitors',
  commentary: 'Most of the growth came from families on the Saturday.',
  brand: 'Lantern Fair',
  heading_small: 'Line-up and stages',
  product_name: 'Night pass',
  sub: 'Access to all late stages',
  tab: 'Stages',
  chip: 'Doors open',
  alert: 'Stage two is running ten minutes late',
  summary: 'Four stages are running on time.',
  caption: 'Photo by a local volunteer',
  verse: 'Light on the water, and music on the wind.',
  signatory: 'Jonah Pell',
  signatory_role: 'Festival director',
  organisation: 'Lantern Fair Trust',
  achievement: 'has completed the volunteer training',
  school: 'Stage Safety Course',
  subject: 'Lantern walk, night two',
  date_issued: '30 August',
  period_label: 'Festival dates',
  highlight_text: 'Family day sold out its food stalls by noon.',
  question_head: 'Questions visitors ask',
  product_line: 'Day pass and night pass',
};

const SAVINGS: Pool = {
  kicker: 'Annual report, invented',
  title: 'Savings grew for the third year in a row',
  subtitle: 'An invented co-operative shares how members saved, borrowed and repaid over the year.',
  meta: 'Larkfield Savings, year to 30 June',
  lead: 'Deposits rose, arrears fell, and more members now hold a plan for the next five years.',
  statement: 'Members who save every month borrow at lower rates.',
  source: 'All figures are invented for this sample.',
  takeaway: 'Arrears fell for the third quarter in a row.',
  note: 'Figures are unaudited and for illustration only.',
  left_heading: 'Savings',
  right_heading: 'Lending',
  thanks: 'Thank you for saving with us.',
  ask: 'Set a monthly transfer of any size and watch it grow.',
  contact: 'members@example.test',
  attribution: 'Daniel Rhee',
  role: 'Chief financial officer',
  quote: 'Members who save every month come back, and they bring a friend.',
  body: 'Deposits grew across every branch. Most of the new money came from monthly transfers under two hundred dollars, which members can change or pause at any time.',
  description: 'A plain summary of what members saved, borrowed and repaid this year.',
  footer: 'Larkfield Savings, invented sample',
  period: 'July to June',
  heading: 'Where the money went',
  label: 'Annual summary',
  name: 'Mei Lindqvist',
  role_name: 'Member services lead',
  price_note: 'Rates shown are invented and may change.',
  item: 'Term deposits',
  result: 'Deposits up 12 per cent',
  point: 'Set one monthly transfer this week',
  event: 'Members evening',
  date: 'Tuesday 3 June',
  venue: 'Larkfield branch, 22 High Street',
  time: 'Doors 6pm, talks 6.30pm',
  price: '$0',
  cta: 'Open a savings plan',
  headline: 'Savings that keep pace',
  tagline: 'Plans you can change at any time.',
  offer: 'No fee on the first year of a plan',
  button: 'Start a plan',
  question: 'Can I pause my transfers?',
  answer: 'Yes. Pause or change them in the app at any time.',
  greeting: 'Good morning, Alex',
  current: 'Your plan is on track',
  destination: 'Goal: emergency fund',
  stat: 'Members saving monthly',
  cell: 'On track',
  highlight: 'Arrears fell for the third quarter in a row.',
  section: 'Deposits',
  metric: 'Deposits grew',
  commentary: 'Growth came from term deposits and the new monthly savings plan.',
  brand: 'Larkfield Savings',
  heading_small: 'Savings plans',
  product_name: 'Monthly plan',
  sub: 'Change or pause at any time',
  tab: 'Plans',
  chip: 'New',
  alert: 'Two plans are past their review date',
  summary: 'Deposits and repayments are on schedule.',
  caption: 'Figures as at 30 June',
  verse: 'Small sums, saved steadily.',
  signatory: 'Daniel Rhee',
  signatory_role: 'Chief financial officer',
  organisation: 'Larkfield Savings Co-operative',
  achievement: 'has completed the financial literacy course',
  school: 'Money Basics Course',
  subject: 'Monthly savings plan',
  date_issued: '1 July',
  period_label: 'Period covered',
  highlight_text: 'Arrears fell for the third quarter in a row.',
  question_head: 'Questions members ask',
  product_line: 'Savings and term deposits',
};

const BIKE: Pool = {
  kicker: 'Pedal Share, invented',
  title: 'Unlock a bike near you in seconds',
  subtitle: 'An invented city bike share with docks on every second corner and a map that is always up to date.',
  meta: 'Pedal Share, city service',
  lead: 'Find a bike, ride it, and drop it at any dock. Your first ride each week is free.',
  statement: 'The fastest way across town is often the one you already own.',
  source: 'Trip figures are invented for this sample.',
  takeaway: 'Evening rides grew fastest, mostly on the harbour route.',
  note: 'Helmets are not supplied. Ride to the conditions.',
  left_heading: 'Ride',
  right_heading: 'Park',
  thanks: 'Thanks for riding with us.',
  ask: 'Try the app free for a week and tell us one thing to fix.',
  contact: 'support@example.test',
  attribution: 'Kit Ogunleye',
  role: 'Product lead',
  quote: 'Most trips are under ten minutes, and most people ride them twice.',
  body: 'Each bike has lights, a bell and a basket. The app shows which docks have space, and a short ride to a dock is always free. Repairs are done within a day.',
  description: 'Unlock a bike, ride it across town and park it at any dock in the city.',
  footer: 'Pedal Share, invented sample',
  period: 'Week to date',
  heading: 'Your rides this week',
  label: 'Trip summary',
  name: 'Jo Varga',
  role_name: 'Member',
  price_note: 'The first 30 minutes are free each day.',
  item: 'Harbour loop',
  result: 'Ride completed',
  point: 'Dock at the station for the nearest space',
  event: 'Community ride',
  date: 'Sunday 7 July',
  venue: 'Harbour Square dock',
  time: 'Start 9am, 12 kilometres',
  price: '$3',
  cta: 'Unlock a bike',
  headline: 'Your bike is one tap away',
  tagline: 'Find it, ride it, park it anywhere.',
  offer: 'First ride free this week',
  button: 'Unlock bike',
  question: 'What if the dock is full?',
  answer: 'Ride to the next dock. The app finds the closest free one.',
  greeting: 'Morning, Jo',
  current: 'Unlock the bike to begin',
  destination: 'Harbour Square',
  stat: 'Kilometres today',
  cell: 'Ready',
  highlight: 'Evening rides grew fastest on the harbour route.',
  section: 'Trips',
  metric: 'Trips taken',
  commentary: 'Most of the new riders came from the station docks.',
  brand: 'Pedal Share',
  heading_small: 'Your trips',
  product_name: 'Monthly pass',
  sub: 'Unlimited 30-minute rides',
  tab: 'Map',
  chip: 'Nearby',
  alert: 'Dock at Quay Road is full',
  summary: 'Every bike on the harbour route is charged.',
  caption: 'Bikes checked this morning',
  verse: 'Wheels turning, city waking.',
  signatory: 'Kit Ogunleye',
  signatory_role: 'Product lead',
  organisation: 'Pedal Share',
  achievement: 'has completed the safe riding course',
  school: 'City Cycling Course',
  subject: 'Harbour loop',
  date_issued: '5 July',
  period_label: 'Period covered',
  highlight_text: 'Evening rides grew fastest on the harbour route.',
  question_head: 'Questions riders ask',
  product_line: 'Single rides and passes',
};

const BY_SCENARIO: Record<Scenario, Pool> = { farm: { ...FARM, ...PAGES_POOL.farm }, bakery: { ...BAKERY, ...PAGES_POOL.bakery }, festival: { ...FESTIVAL, ...PAGES_POOL.festival }, savings: { ...SAVINGS, ...PAGES_POOL.savings }, bike: { ...BIKE, ...PAGES_POOL.bike } };

/** Whole sentences that can be added to a text to lengthen it. Each is complete on its own. */
const EXTRA = [
  'Every change is tested on a few sites before it reaches everyone.',
  'The team writes down what it hears and checks it again next season.',
  'Questions are answered within one working day.',
  'Each batch is checked by hand before it leaves the site.',
  'Partners can see the same figures at any time, and nothing is hidden.',
  'The plan is reviewed every quarter, and the changes are published.',
  'Families are welcome, and there is a quiet space for young children.',
];

/** Whole phrases of middle length. Over-limit samples use one that is longer than the limit but still fits the stepped type. */
const MIDDLE = [
  "Plans are reviewed every quarter.",
  "Each step is checked by a second person.",
  "Nothing is hidden from the people it affects.",
  "Questions are answered within one working day.",
  "Every change starts as a small trial.",
  "The team meets partners twice a year.",
  "Results are published whether good or bad.",
  "Local suppliers are paid within fourteen days.",
  "Families are welcome at every session.",
  "Printed copies are free on request.",
  "The plan changes when the evidence does.",
  "A short summary sits at the top of every page.",
];

/** Short whole phrases. Used when a slot is too small for its sample. */
const SHORT = ['Yes.', 'Join us.', 'Read more', 'Open today', 'Thank you.', 'Ready now', 'Next step', 'Sold out', 'Coming soon', 'Free entry', 'Most popular', 'This week', 'Last month', 'Plain words', 'Fresh today', 'See the plan', 'Book now', 'On time', 'All clear', 'Good news'];

/** Short headlines in each world, for titles that must fit a small slot. Whole phrases, never cut. */
const SHORT_BY: Record<Scenario, string[]> = {
  farm: ['Sensors on every block', 'Water where it is dry', 'Trial results', 'A plan for spring', 'Fewer dry days'],
  bakery: ['Fresh every morning', 'Sourdough, seeded and rye', 'This weekend only', 'Baked before seven', 'Pre-order for Saturday'],
  festival: ['Three nights, one river', 'Free entry all weekend', 'Lanterns on the water', 'Four stages, one wharf', 'Family day is free'],
  savings: ['Savings that keep pace', 'Deposits up this year', 'Plans you can change', 'Three years of growth', 'Arrears fell again'],
  bike: ['Unlock a bike in seconds', 'Park at any dock', 'Your first ride is free', 'The harbour loop', 'Ride, then park it'],
};

function candidatesFor(name: string, pool: Pool, scenario: Scenario): string[] {
  // Initials are read from the name in the same world, so a badge never shows a word.
  const named = pool.name ?? pool.attribution ?? FARM.name ?? '';
  const derived = name === 'initials' ? named.split(/\s+/).map((w) => w.charAt(0)).slice(0, 2).join('').toUpperCase() : undefined;
  const web = webSample(name);
  const typical = (typeof web === 'string' ? web : undefined) || derived || pool[name] || FARM[name] || `The ${name.replace(/_/g, ' ')} for this sample.`;
  return [typical, ...SHORT_BY[scenario], ...SHORT];
}

/** The longest whole candidate that fits `target`. Falls back to the shortest candidate when none fits. */
function longestFitting(cands: string[], target: number): string {
  const fitting = cands.filter((c) => c.length <= target);
  if (fitting.length > 0) return fitting.reduce((a, b) => (b.length > a.length ? b : a));
  return cands.reduce((a, b) => (b.length < a.length ? b : a));
}

/** Adds whole sentences to `text` while it stays within `target`. Never cuts a sentence. */
function lengthen(text: string, target: number): string {
  let out = text;
  for (;;) {
    const next = EXTRA.filter((s) => `${out} ${s}`.length <= target).sort((a, b) => b.length - a.length)[0];
    if (!next) return out;
    out = `${out} ${next}`;
  }
}

function targetFor(max: number, variant: Variant): number {
  switch (variant) {
    case 'short': return Math.max(4, Math.round(max * 0.3));
    case 'typical': return max;
    case 'limit': return max;
    case 'over1': return capacityAt(max, 1);
    case 'over2': return capacityAt(max, MAX_STEPS);
  }
}

/** The typical line when it fits the target, otherwise the longest whole phrase that does. */
function pick(cands: string[], target: number): string {
  if (cands[0]!.length <= target) return cands[0]!;
  return longestFitting(cands.slice(1), target) || longestFitting(cands, target);
}

/** One text slot's sample: whole phrases only, fitted to the variant's target length. Names stay names. */
export function sampleText(name: string, max: number, variant: Variant, scenario: Scenario = 'farm'): string {
  const pool = BY_SCENARIO[scenario];
  const cands = candidatesFor(name, pool, scenario);
  const target = targetFor(max, variant);
  if (variant === 'short') return pick(cands, target);
  if (variant === 'typical') return pick(cands, max);
  // Body-length slots may take whole extra sentences; short slots such as names never do.
  const grow = (text: string) => (target >= 60 ? lengthen(text, target) : text);
  if (variant === 'limit') return grow(pick(cands, target));
  // Over-limit variants must really be longer than the slot, so the fill has to step the type down to fit them.
  const floor = variant === 'over2' ? capacityAt(max, 1) : max;
  const longer = [...cands, ...MIDDLE].filter((c) => c.length > floor && c.length <= target);
  if (longer.length > 0) return longer.reduce((a, b) => (b.length > a.length ? b : a));
  const joined = cands.flatMap((c) => MIDDLE.map((m) => `${c} ${m}`)).filter((c) => c.length > floor && c.length <= target);
  if (joined.length > 0) return joined.reduce((a, b) => (b.length > a.length ? b : a));
  return grow(longestFitting(cands, max));
}

const CHART = {
  bars: { kind: 'bars' as const, labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], values: [12, 18, 15, 24, 29, 33, 31, 27, 36, 41, 38, 44], unit: '' },
  line: { kind: 'line' as const, labels: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8'], values: [4, 7, 6, 11, 13, 12, 16, 19], unit: '' },
  donut: { kind: 'donut' as const, labels: ['Dairy', 'Bakery', 'Produce', 'Drinks', 'Other'], values: [40, 25, 20, 10, 5], unit: '%' },
};

/** Table rows are invented and the arithmetic is right: unit price × quantity = total. */
const TABLE = {
  columns: ['Item', 'Unit price', 'Quantity', 'Total'],
  rows: [
    ['Business card pack', '$42', '2', '$84'],
    ['Flyer, A5 (100)', '$18', '10', '$180'],
    ['Banner, 3 m', '$65', '2', '$130'],
    ['Sticker sheet', '$12', '10', '$120'],
    ['Tote bag, print', '$9', '6', '$54'],
    ['Poster, A2', '$14', '4', '$56'],
  ],
};

const NUMBERS: Record<string, Array<{ value: string; label: string }>> = {
  ...PAGES_NUMBERS,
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

/** Lists take their items from the scenario where it has its own, so the board reads as one world. */
const SCENARIO_ITEMS: Partial<Record<Scenario, Record<string, string[]>>> = {
  bakery: { points: ['Dough mixed the evening before', 'Shaped by hand at four', 'Sold out most mornings'], items: ['Sourdough', 'Seeded loaf', 'Almond croissant', 'Rye'], steps: ['Mix the dough at night', 'Shape at four', 'Bake from six'], tabs: ['Bread', 'Pastry', 'Coffee', 'Order'], alerts: ['Rye is almost sold out', 'Oven two needs a service', 'Two pre-orders are not collected'], features: ['Fresh each morning', 'Pre-order online', 'Local flour'], bullets: ['Order before Friday night', 'Collect before nine', 'Bring a bag, please'] },
  festival: { points: ['Four stages, one river', 'Free entry for everyone', 'Late sets ticketed'], items: ['Opening walk', 'Family day', 'Night market', 'Lantern close'], steps: ['Collect a wristband', 'Walk to the water', 'Follow the lanterns'], tabs: ['Stages', 'Food', 'Map', 'Help'], alerts: ['Stage two is running late', 'Gate three is closed for repairs', 'Lost children meet at the info tent'], features: ['Free entry', 'Four stages', 'Family day', 'Lantern walk'], bullets: ['Arrive before six', 'Bring water and a jacket', 'Keep to the path'] },
  savings: { points: ['Deposits grew in every branch', 'Arrears fell for three quarters', 'Members can pause at any time'], items: ['New savers', 'Plans opened', 'Loans repaid', 'Calls answered'], steps: ['Choose a monthly amount', 'Set a goal and a date', 'Review it each quarter'], tabs: ['Savings', 'Loans', 'Plans', 'Help'], alerts: ['Two plans are past their review date', 'One loan repayment is due this week', 'Statement is ready to read'], features: ['Pause any time', 'Clear monthly statement', 'No fee in year one'], bullets: ['Set one transfer this week', 'Check the plan each quarter', 'Ask a branch adviser'] },
  bike: { points: ['Unlock with the app in seconds', 'Park at any dock in the city', 'The first 30 minutes are free'], items: ['Trips today', 'Bikes charged', 'Docks free', 'Repairs done'], steps: ['Find a bike on the map', 'Unlock it with the app', 'Park at any dock'], tabs: ['Map', 'Trips', 'Pass', 'Help'], alerts: ['Dock at Quay Road is full', 'Two bikes need a new basket', 'Harbour route is closed for works'], features: ['Live dock map', 'Lights and bell on every bike', 'Monthly pass'], bullets: ['Ride to the next dock if one is full', 'Lights on after dusk', 'Report a fault in the app'] },
};

function itemsFor(name: string, scenario: Scenario): string[] {
  return SCENARIO_ITEMS[scenario]?.[name] ?? PAGES_ITEMS[scenario]?.[name] ?? ITEMS[name] ?? [];
}

function listFor(slot: { name: string; items: [number, number]; max: number }, variant: Variant, scenario: Scenario): string[] {
  const [lo, hi] = slot.items;
  const count = variant === 'short' ? lo : variant === 'limit' || variant === 'over1' || variant === 'over2' ? hi : Math.min(hi, Math.max(lo, 3));
  const web = webSample(slot.name);
  const source = Array.isArray(web) && web.every((x) => typeof x === 'string') ? (web as string[]) : itemsFor(slot.name, scenario);
  const pool = source.length > 0 ? source : Array.from({ length: hi }, (_, i) => `Point ${i + 1} for this sample.`);
  const base = Array.from({ length: count }, (_, i) => pool[i % pool.length]!);
  const target = targetFor(slot.max, variant);
  return base.map((s) => (s.length <= target ? s : longestFitting([s, ...SHORT], target)));
}

function figuresFor(slot: { name: string; items?: [number, number]; max: number; labelMax: number }, variant: Variant): unknown {
  const web = webSample(slot.name);
  const single = web && !Array.isArray(web) && typeof web === 'object' && 'value' in web ? [web as { value: string; label: string }] : undefined;
  const source = single ?? (Array.isArray(web) && web.length && typeof web[0] === 'object' && 'value' in web[0] ? (web as Array<{ value: string; label: string }>) : NUMBERS[slot.name] ?? [{ value: '7', label: 'invented figure' }]);
  const count = slot.items ? (variant === 'short' ? slot.items[0] : Math.min(slot.items[1], Math.max(slot.items[0], source.length))) : 1;
  const pick = Array.from({ length: count }, (_, i) => source[i % source.length]!);
  const label = (v: string) => (v.length <= slot.labelMax ? v : longestFitting([v, ...SHORT], slot.labelMax));
  const figures = pick.map((f) => ({ value: f.value, label: label(f.label) }));
  return slot.items ? figures : figures[0];
}

function chartFor(slot: { name: string; points: [number, number] }, variant: Variant): unknown {
  const web = webSample(slot.name) as unknown as ChartData | undefined;
  if (web && typeof web === 'object' && 'kind' in web) {
    const d = web;
    const n = variant === 'short' ? slot.points[0] : slot.points[1];
    return { ...d, labels: d.labels.slice(0, n), values: d.values.slice(0, n), series: d.series?.map((x) => ({ ...x, values: x.values.slice(0, n) })) };
  }
  const key = slot.name === 'donut' ? 'donut' : slot.name.includes('line') ? 'line' : 'bars';
  const base = CHART[key];
  const n = variant === 'short' ? slot.points[0] : slot.points[1];
  const labels = base.labels.slice(0, n);
  const values = base.values.slice(0, n);
  return { kind: base.kind, labels, values, unit: base.unit };
}

function tableFor(slot: { name: string; columns: [number, number]; rows: [number, number]; max: number }, variant: Variant): unknown {
  const web = webSample(slot.name) as unknown as { columns?: string[]; rows?: string[][] } | undefined;
  if (web && Array.isArray(web.columns) && Array.isArray(web.rows)) {
    const t = { columns: web.columns, rows: web.rows };
    const cols = variant === 'short' ? slot.columns[0] : Math.min(slot.columns[1], t.columns.length);
    const rowsN = variant === 'short' ? slot.rows[0] : Math.min(slot.rows[1], t.rows.length);
    const target = targetFor(slot.max, variant);
    const cut = (s: string) => (s.length <= target ? s : longestFitting([s, ...SHORT], target));
    return { columns: t.columns.slice(0, cols), rows: t.rows.slice(0, rowsN).map((r) => r.slice(0, cols).map(cut)) };
  }
  const data = PAGES_TABLES[slot.name] ?? TABLE;
  const cols = variant === 'short' ? slot.columns[0] : Math.min(slot.columns[1], data.columns.length);
  const rowsN = variant === 'short' ? slot.rows[0] : Math.min(slot.rows[1], data.rows.length);
  const target = targetFor(slot.max, variant);
  const cell = (s: string) => (s.length <= target ? s : longestFitting([s, ...SHORT], target));
  return {
    columns: data.columns.slice(0, cols),
    rows: data.rows.slice(0, rowsN).map((r) => r.slice(0, cols).map(cell)),
  };
}

export const SAMPLE_PICTURE = { asset: 'sample-picture', alt: 'An invented picture of a field at dusk' };

/** A scenario for each layout, spread across the five worlds so a family does not read as one sentence repeated. */
export function scenarioFor(layoutId: string): Scenario {
  let h = 0;
  for (const ch of layoutId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SCENARIOS[h % SCENARIOS.length]!;
}

/** Content for every slot of a layout, at one length. Optional slots are included only when `withOptional` is set. */
export function sampleContent(layout: Layout, variant: Variant = 'typical', withOptional = true, withPicture = true, scenario: Scenario = scenarioFor(layout.id)): Content {
  const own = posterSample(layout, variant, withOptional, withPicture);
  if (own) return own;
  const out: Content = {};
  for (const slot of layout.slots as SlotSpec[]) {
    if (!slot.required && !withOptional) continue;
    if (slot.kind === 'picture') {
      if (withPicture) out[slot.name] = SAMPLE_PICTURE;
      continue;
    }
    if (slot.kind === 'text') out[slot.name] = sampleText(slot.name, (slot as TextSlot).max, variant, scenario);
    else if (slot.kind === 'list') out[slot.name] = listFor(slot, variant, scenario);
    else if (slot.kind === 'figure') out[slot.name] = figuresFor(slot, variant);
    else if (slot.kind === 'chart') out[slot.name] = chartFor(slot, variant);
    else if (slot.kind === 'table') out[slot.name] = tableFor(slot, variant);
  }
  return out;
}
