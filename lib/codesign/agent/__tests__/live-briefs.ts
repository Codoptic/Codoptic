/** Ten briefs as a person would type them. Every name is invented. */
export interface LiveBrief {
  slug: string;
  text: string;
  /** A reference picture sent with the brief, when the brief asks for one. */
  picture?: boolean;
}

export const LIVE_BRIEFS: LiveBrief[] = [
  { slug: 'pitch-deck', text: 'I need a 5-slide pitch deck for Brightwell Labs, a seed-stage company making soil sensors for orchards. We raised $2.4m, we have 14 paying farms and we are raising the next round. Cover the team, the problem, the product, traction and the ask.' },
  { slug: 'one-page-report', text: 'One-page quarterly report for the board of Northfield Credit Union. Q3 deposits up 6%, loan arrears at 2.1%, a new branch opens in March. Keep it plain, A4, one page.' },
  { slug: 'event-poster', text: 'Poster for Riverside Jazz Night, Friday 12 June at the Old Mill Hall, doors 7pm, tickets $25 at riversidejazz.example. Bold and fun, people should read it from across the street.' },
  { slug: 'landing-page', text: 'Landing page for Juniper Pet Care, a dog-walking and drop-in service in Maplewood. Book online, insured walkers, a free meet-and-greet first.' },
  { slug: 'phone-flow', text: 'Three phone screens for a bike-share app called Spokely: unlock a bike, the ride in progress, and pay and end the ride.' },
  { slug: 'social-three-sizes', text: 'Social picture for Harbourline Coffee\u2019s winter blend, Ember Roast. I need it as an Instagram square, a story and a LinkedIn banner.' },
  { slug: 'price-list', text: 'Price list for Kestrel Print Shop: business cards, flyers and banners, prices per 100 or per item. A clean one-page price sheet.' },
  { slug: 'certificate', text: 'Certificate of completion for the Ashgrove Safety Course, for Dana Okafor, completed 4 May, signed by the course lead Priya Nair.' },
  { slug: 'dashboard-screen', text: 'A dashboard screen for a warehouse manager at Cobalt Logistics: orders today, late shipments, stock alerts, and dispatches per hour as a chart.' },
  { slug: 'reference-picture', text: 'Use the attached photo as the hero of a landing page for Fernleaf Tea Rooms, a small tea room. Keep the photo\u2019s colours.', picture: true },
];
