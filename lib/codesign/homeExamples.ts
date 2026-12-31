/**
 * The six examples on the Codesign home page. Each is a real layout from the layout library, filled with made-up words that
 * match its card, in a theme of its own, so its picture looks like something a person would want to make. Pure: the same
 * definition always gives the same design.
 */
import { fillLayout } from './layouts/fill';
import type { SizeKey } from './layouts/types';
import type { Board, Design, DesignElement, Token } from './types';

export type HomeExampleKind = 'slide' | 'app' | 'document' | 'web' | 'poster' | 'social';

export interface HomeExample {
  kind: HomeExampleKind;
  /** The layout in lib/codesign/layouts that draws it. */
  layout: string;
  theme: string;
  size: SizeKey;
  /** Words for each slot of the layout. Made up; the picture slots are left out. */
  content: Record<string, unknown>;
  /** Words from the card that the picture must show, so a card and its picture never disagree. */
  mustShow: string[];
}

export const HOME_EXAMPLES: HomeExample[] = [
  {
    kind: 'slide',
    layout: 'slide-cover-bleed',
    theme: 'high-contrast',
    size: 'slide',
    content: {
      kicker: 'Pitch deck · Seed round',
      title: 'Morning Bean Club',
      subtitle: 'Freshly roasted coffee, delivered to your door every month.',
      meta: 'The founders · 2027',
    },
    mustShow: ['Morning Bean Club', 'coffee'],
  },
  {
    kind: 'app',
    layout: 'phone-signin',
    theme: 'ocean-deep',
    size: 'phone',
    content: {
      ph_signin_title: 'Sign in to Pedal Pass',
      ph_signin_lead: 'Unlock a bike near you in seconds.',
      ph_signin_fields: [
        { value: 'you@example.com', label: 'Email' },
        { value: 'At least 8 characters', label: 'Password' },
      ],
      ph_signin_cta: 'Sign in',
      ph_signin_link: 'New here? Create an account',
    },
    mustShow: ['Sign in', 'bike'],
  },
  {
    kind: 'document',
    layout: 'report-memo',
    theme: 'paper-serif',
    size: 'page',
    content: {
      kicker: 'Product brief',
      title: 'Dock Planner: scheduling for a busy warehouse',
      period: 'Draft · March 2027',
      section: 'Risks we are watching',
      commentary: 'Dock Planner books each delivery truck into a loading bay and warns the dispatcher when a slot is at risk. It replaces the spreadsheets that three warehouses use today.',
      points: [
        'Drivers may arrive early or late, so each slot needs spare time.',
        'Bay sensors must be installed before the pilot starts.',
        'Staff need short training before the spreadsheets are retired.',
        'The first-year cost depends on the number of sites.',
      ],
    },
    mustShow: ['warehouse', 'Risks'],
  },
  {
    kind: 'web',
    layout: 'web-page',
    theme: 'terracotta-sand',
    size: 'web',
    content: {
      nav_nav_brand: 'Crumb & Co.',
      nav_nav_links: ['Menu', 'Hours', 'Visit'],
      nav_nav_cta: 'Order ahead',
      hero_hero_kicker: 'Local bakery · since 1998',
      hero_hero_title: 'Bread baked before sunrise',
      hero_hero_lead: 'Sourdough, pastries and coffee from our corner shop on Elm Street.',
      hero_hero_cta: 'See the menu',
      features_features_title: 'Our menu favourites',
      features_features_items: [
        { value: 'Sourdough loaf', label: 'Long ferment, a crisp crust.' },
        { value: 'Almond croissant', label: 'Filled fresh every morning.' },
        { value: 'Flat white', label: 'Beans from a local roaster.' },
      ],
      faq_faq_title: 'Opening hours and visits',
      faq_faq_items: [
        { value: 'When are you open?', label: 'Monday to Saturday, 6 am to 4 pm. Sunday, 7 am to 1 pm.' },
        { value: 'Can I visit in a group?', label: 'Yes. Send a visit request for groups of six or more.' },
      ],
      cta_cta_title: 'Come in for a visit',
      cta_cta_lead: 'Send us a note and we will hold your order for pickup.',
      cta_cta_button: 'Send a visit request',
      cta_cta_contact: 'hello@crumbandco.example · 12 Elm Street',
    },
    mustShow: ['bakery', 'menu', 'Hours', 'visit'],
  },
  {
    kind: 'poster',
    layout: 'poster-agenda',
    theme: 'sunset-dark',
    size: 'poster',
    content: {
      kicker: 'Summer 2027',
      title: 'Summer Sound Festival',
      items: ['Mira Vale', 'The Low Tides', 'Kade & Ren', 'Juniper Set', 'Harbour DJs'],
      foot: 'Dates: 12 to 14 July · Riverside Park · Tickets at sound.example',
    },
    mustShow: ['Summer', 'Festival', 'Tickets'],
  },
  {
    kind: 'social',
    layout: 'social-announce',
    theme: 'citrus-play',
    size: 'square',
    content: {
      kicker: 'Riverside neighbours',
      title: 'Clean-up this Saturday morning',
      lead: 'Meet at the footbridge at 8 am. Gloves and bags are provided.',
      cta: 'Sign up',
    },
    mustShow: ['Clean-up', 'Saturday'],
  },
];

/** The example for a home page card, by its kind. */
export function homeExample(kind: string): HomeExample | undefined {
  return HOME_EXAMPLES.find((e) => e.kind === kind);
}

/** The design an example shows: its one board, drawn by the layout. Throws if the layout refuses the words, which a test catches. */
export function buildHomeExample(example: HomeExample): Design {
  const result = fillLayout(example.layout, { theme: example.theme, size: example.size, content: example.content });
  if (!result.ok) throw new Error(`The example ${example.kind} does not fit its layout: ${result.errors.join(' ')}`);
  const tokens: Token[] = result.tokens.map((t) => ({ name: t.name, value: t.value, kind: t.kind === 'size' || t.kind === 'other' ? 'other' : t.kind }));
  const board: Board = {
    id: 'b1',
    name: `${example.kind[0]!.toUpperCase()}${example.kind.slice(1)} example`,
    page: 'p1',
    kind: result.kind,
    x: 0,
    y: 0,
    w: result.w,
    h: result.h,
    ...(result.fluid ? { fluid: true } : {}),
    root: result.root as DesignElement,
  };
  return {
    format: 1,
    id: `example-${example.kind}`,
    title: example.kind,
    revision: 1,
    pages: [{ id: 'p1', name: 'Page 1' }],
    boards: [board],
    notes: [],
    tokens,
    tweaks: [],
    states: {},
    components: [],
    comments: [],
    assets: {},
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Every word of a design's visible text, lower case, for checking that a picture shows what its card says. */
export function designWords(design: Design): string {
  const out: string[] = [];
  const walk = (el: DesignElement) => {
    for (const child of el.children) {
      if ('text' in child) out.push(child.text);
      else walk(child);
    }
  };
  for (const board of design.boards) walk(board.root);
  // The layouts keep short phrases together with non-breaking spaces; for matching words, those are spaces.
  return out.join(' ').replace(/\u00a0/g, ' ');
}
