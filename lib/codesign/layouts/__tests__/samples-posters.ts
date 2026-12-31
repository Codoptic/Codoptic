/**
 * Sample content for the poster and social layouts, for tests and the gallery only. Every name, place, number and price is
 * invented. Each text slot has whole phrases, and each one is chosen to fit its limit: short takes the shortest, typical the
 * first, limit the longest that fits. Layouts with no entry here use the shared samples in samples.ts.
 */
import type { Content, Layout, SlotSpec } from '../types';
import type { Variant } from './samples';

const PICTURE = { asset: 'sample-picture', alt: 'An invented picture of a field at dusk' };

type Texts = Record<string, string[]>;
type Lists = Record<string, string[]>;
type Figures = Record<string, Array<{ value: string; label: string }>>;

const TEXTS: Record<string, Texts> = {
  'poster-type': {
    kicker: ['Lantern Fair, spring session'],
    first: ['Lanterns', 'Lantern nights', 'Harbour lights'],
    second: ['on the river', 'on the river, free', 'for every family'],
    third: ['Music, food and boats on the water, free to enter.', 'Music and food on the water.'],
    foot: ['Harbour wharf, 19 to 21 September', 'Harbour wharf, September'],
  },
  'poster-arch': {
    kicker: ['Seed round, spring session'],
    title: ['Sensors on every block, one season at a time', 'Sensors on every block'],
    date: ['Sunday 7 July', 'Sunday 7 July, 9am'],
    place: ['Harbour Square dock, gate two', 'Harbour Square dock'],
    time: ['Start 9am, 12 kilometres', 'Start 9am'],
  },
  'poster-blocks': {
    kicker: ['Quay Road Bikes, season open'],
    title: ['Unlock a bike near you in seconds', 'Unlock a bike in seconds'],
    date: ['Sunday 7 July', 'Sunday 7 July'],
    place: ['Harbour Square dock, Quay Road', 'Harbour Square dock'],
    time: ['Start 9am, 12 kilometres', 'Start 9am'],
    cta: ['Book your ride', 'Book now'],
  },
  'poster-drawing': {
    drawing: ['music', 'food', 'sport', 'market', 'talk', 'garden', 'sea', 'winter', 'sun'],
    kicker: ['Lantern Fair'],
    title: ['Three nights, one river', 'Three nights'],
    lead: ['Music, food and boats along the wharf, free to enter.', 'Music and food, free.'],
    foot: ['Harbour wharf, 19 to 21 September'],
  },
  'poster-details': {
    kicker: ['Community open day'],
    title: ['Ellery Street Garden Open Day', 'Garden open day'],
    when: ['Saturday 14 February 2027, 9am', 'Saturday, 9am'],
    lead: ['Join us for a morning in the garden: tours, a seed swap and morning tea.', 'Tours and a seed swap.'],
    foot: ['Ellery Street Community Garden, 12 Ellery Street. Email garden@example.org', 'Ellery Street, free to enter'],
  },
  'poster-agenda': {
    kicker: ['Saturday 19 September'],
    title: ['Lantern Fair programme', 'Community evening'],
    foot: ['Harbour wharf, free to enter, all ages'],
  },
  'poster-picture': {
    kicker: ['Lantern Fair, spring'],
    title: ['On the water at dusk', 'Lanterns on the water'],
    lead: ['Music, food and boats, all free to enter.', 'Free to enter all weekend.'],
  },
  'poster-notice': {
    message: ['Book your place before Friday', 'Seats close on Friday', 'Book by Friday'],
    action: ['Book now', 'Book a seat'],
    detail: ['Larkfield Savings, branch hall, 9am', 'Branch hall, 9am'],
  },
  'social-announce': {
    kicker: ['Seed round, spring session'],
    title: ['Sensors that tell growers when the soil is dry', 'Sensors for dry soil'],
    lead: ['What the team tried first, what it learned, and what it will build next.', 'What the team learned this season.'],
    cta: ['Book a visit', 'Book now'],
  },
  'social-quote': {
    quote: ['We stopped guessing when to water, and the crop showed the difference within a month.', 'We stopped guessing when to water.'],
    attribution: ['Mira Calder', 'Mira Calder'],
    role: ['Operations lead', 'Operations lead, Lark Hollow'],
  },
  'social-offer': {
    kicker: ['Spring pass'],
    offer: ['Spring pass, half price for members', 'Spring pass, half price'],
    price: ['$49', '$49.50'],
    ends: ['Ends 31 March', 'Ends 31 March, 6pm'],
    cta: ['Buy a pass', 'Buy now'],
    terms: ['Members only. One pass per rider. Terms apply.', 'Members only.'],
  },
  'social-event': {
    day: ['07', '7'],
    month: ['July 2027', 'July'],
    kicker: ['Quay Road Bikes'],
    title: ['Harbour loop, a guided ride', 'Harbour loop'],
    place: ['Harbour Square dock', 'Harbour Square'],
    time: ['Start 9am, 12 kilometres', 'Start 9am'],
  },
  'social-picture': {
    kicker: ['Lantern Fair'],
    line: ['Lanterns on the water at dusk', 'Lanterns at dusk'],
    detail: ['Lanterns float from the wharf until ten.', 'Free to walk, all weekend.'],
  },
  'social-tips': {
    series: ['Spring sensor tips', 'Spring tips'],
    step: ['1 of 3', '2 of 3', '3 of 3'],
    tip: ['Check the soil before you water', 'Check the soil at three depths before you water any row', 'Check the soil first'],
    note: ['Two minutes with a probe saves a week of guessing.', 'Two minutes saves a week.'],
  },
};

const LISTS: Record<string, Lists> = {
  'poster-agenda': { items: ['6pm Welcome and music', '6:30pm Food stalls', '7pm Lantern walk', '7:30pm Storytelling', '8:30pm Close'] },
  'poster-details': { details: ['Plot size: 3 m x 3 m', 'Cost per season: $40', 'Includes: water and tools', 'Bring: ID and payment', 'Garden tours every hour', 'Kids planting corner', 'Morning tea provided', 'Plot sign-up on site'] },
};

const FIGURES: Record<string, Figures> = {
  'social-stat': { figure: [{ value: '14', label: 'paying farms' }, { value: '3 years', label: 'of growth' }] },
};

/** The longest candidate that fits the limit, or the shortest when none does. */
function fitting(cands: string[], max: number): string | undefined {
  const ok = cands.filter((c) => c.length <= max);
  if (ok.length === 0) return undefined;
  return ok.reduce((a, b) => (b.length > a.length ? b : a));
}

function pickText(cands: string[], max: number, variant: Variant): string | undefined {
  if (cands.length === 0) return undefined;
  if (variant === 'short') return cands.reduce((a, b) => (b.length < a.length ? b : a));
  if (variant === 'typical') return cands[0]!.length <= max ? cands[0] : fitting(cands, max);
  return fitting(cands, max);
}

/** Content for a poster or social layout from the samples above, or undefined when the layout has none. */
export function posterSample(layout: Layout, variant: Variant, withOptional: boolean, withPicture: boolean): Content | undefined {
  const texts = TEXTS[layout.id];
  if (!texts) return undefined;
  const out: Content = {};
  for (const slot of layout.slots as SlotSpec[]) {
    if (!slot.required && !withOptional) continue;
    if (slot.kind === 'picture') {
      if (withPicture) out[slot.name] = PICTURE;
      continue;
    }
    if (slot.kind === 'text') {
      const v = pickText(texts[slot.name] ?? [], slot.max, variant);
      if (v !== undefined) out[slot.name] = v;
      continue;
    }
    if (slot.kind === 'list') {
      const pool = LISTS[layout.id]?.[slot.name] ?? [];
      const [lo, hi] = slot.items;
      const n = variant === 'short' ? lo : variant === 'typical' ? Math.min(hi, Math.max(lo, 3)) : hi;
      out[slot.name] = Array.from({ length: n }, (_, i) => pool[i % pool.length]!).map((s) => (s.length <= slot.max ? s : fitting([s], slot.max) ?? s));
      continue;
    }
    if (slot.kind === 'figure') {
      const figs = FIGURES[layout.id]?.[slot.name] ?? [];
      const f = figs[0];
      if (f) out[slot.name] = { value: f.value, label: f.label.length <= slot.labelMax ? f.label : f.label.slice(0, slot.labelMax) };
    }
  }
  return out;
}
