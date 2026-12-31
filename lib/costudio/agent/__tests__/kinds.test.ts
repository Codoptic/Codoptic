import { describe, expect, it } from 'vitest';
import { detectKind, type Kind } from '../shape';

// The kind comes from the words of the request. The first kind word in the sentence wins, so "a story about our product"
// is a story and "an ad that tells a story" is an advert. Each row is a real-sounding request and the kind it must read as.
const CASES: Array<[string, Kind]> = [
  ['a 30 second ad for our new coffee', 'advert'],
  ['an ad that tells a story about our bakery', 'advert'],
  ['a commercial for the new running shoe', 'advert'],
  ['promo video for the summer sale', 'advert'],
  ['a short that will sell our standing desks', 'advert'],
  ['a 20 second spot to promote our gym membership', 'advert'],
  ['a special offer for the first 50 customers', 'advert'],
  ['explain the offer we have on memberships', 'explainer'],
  ['explain how our scheduler works', 'explainer'],
  ['how our scheduler works, for new staff', 'explainer'],
  ['a how-to on setting up the router', 'explainer'],
  ['a tutorial on pruning apple trees', 'explainer'],
  ['walk through the steps to apply for a permit', 'explainer'],
  ['a bakery film', 'explainer'],
  ['a guide to our refund policy', 'explainer'],
  ['a story about our product', 'story'],
  ['a story about my grandmother and her bakery', 'story'],
  ['a 45 second children\'s story about a lighthouse cat', 'story'],
  ['tell the story of how we started in a garage', 'story'],
  ['a tale of two cities for the school', 'story'],
  ['my journey from nurse to founder', 'story'],
  ['once upon a time, a fox and a river', 'story'],
  ['a memoir clip about my years at sea', 'story'],
  ['an open day event for the bakery on Saturday', 'event'],
  ['a short for our open day on Saturday', 'event'],
  ['promo for the community festival in March', 'advert'], ['the community festival in March, filmed for the council', 'event'],
  ['invite people to our workshop on sourdough', 'event'],
  ['a trailer for the Friday band night concert', 'trailer'],
  ['a teaser for our new podcast', 'trailer'],
  ['a trailer for the bakery documentary', 'trailer'],
  ['our product launch video for the new kettle', 'product'],
  ['a product film for the smart lamp', 'product'],
  ['show off the features of the new app', 'product'],
  ['a gadget demo for the robot vacuum', 'product'],
  ['a reel for instagram about the bakery', 'social'],
  ['a tiktok about our new croissant', 'social'],
  ['a short social post for the weekend menu', 'social'],
  ['a tribute to my dad who loved the sea', 'tribute'],
  ['a memorial film for our founder', 'tribute'],
  ['a film that will help us remember our late teacher', 'tribute'],
  ['a year in review for the crew at the depot', 'tribute'],
  ['celebrate the life of Margaret Ng', 'tribute'],
  ['a farewell film for Joan who retires in June', 'tribute'],
  ['a memory of our first ten years', 'tribute'],
  ['a video about the bakery', 'explainer'],
  ['a film for the council about the library', 'explainer'],
];

describe('detectKind', () => {
  it.each(CASES)('reads "%s" as %s', (request, kind) => {
    expect(detectKind(request)).toBe(kind);
  });

  it('has at least forty real-sounding requests covering every kind', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40);
    const kinds = new Set(CASES.map(([, k]) => k));
    for (const k of ['advert', 'explainer', 'story', 'event', 'product', 'social', 'tribute', 'trailer'] as const) expect(kinds.has(k)).toBe(true);
  });
});
