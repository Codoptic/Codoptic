import { describe, expect, it } from 'vitest';
import { pictureRequest } from '../prompt';
import { referencesFor } from '../references';
import { project, shot } from './fixtures';
import type { Project, Shot } from '../types';

// The six shots of the real film (costudio-real/film-3), with the four references the planner wrote for it.
const REQUEST = "Make a 30 second film about a lighthouse keeper's cat who waits each night for the supply boat. Gentle and a little funny, told by a storyteller.";
const film: Project = project({
  idea: REQUEST,
  look: 'Muted coastal tones: slate blues, weathered whites, warm amber lantern light. Soft focus, natural light, slight film grain. Slow, deliberate pacing.',
  references: [
    { id: 'cat', name: "The Keeper's Cat", kind: 'person', look: 'A scruffy gray tabby with a nick in one ear, fur salt-stiffened, eyes amber.', asset: null },
    { id: 'lighthouse', name: 'The Lighthouse', kind: 'place', look: 'White stone tower with red lantern room, weathered by wind and spray, perched on a rocky cliff.', asset: null },
    { id: 'keeper', name: 'The Keeper', kind: 'person', look: 'An older man in a wool coat and cap, hands rough from rope and salt, moving with quiet routine.', asset: null },
    { id: 'boat', name: 'The Supply Boat', kind: 'product', look: 'A sturdy wooden launch, painted white with a blue stripe, chugging through chop, loaded with crates.', asset: null },
  ],
});
const REAL: Array<{ n: number; picture: string; refs: string[] }> = [
  { n: 1, picture: 'The cat curled asleep on the warm stone floor of the lantern room, the great Fresnel lens turning overhead, casting slow sweeps of light across his fur.', refs: ['cat', 'lighthouse', 'keeper'] },
  { n: 2, picture: "The keeper's hands turning the heavy brass crank, the weight descending, gears clicking into rhythm.", refs: ['keeper', 'lighthouse', 'cat'] },
  { n: 3, picture: 'The cat seated on the windowsill, tail flicking, gaze fixed on the dark water where a single white light bobs on the horizon.', refs: ['cat', 'lighthouse', 'boat'] },
  { n: 4, picture: 'The supply boat pitching in the swell, lanterns swinging, the helmsman peering toward the cliff.', refs: ['boat', 'lighthouse'] },
  { n: 5, picture: 'The keeper hauling a crate ashore via the davit, the cat weaving between his boots, meowing.', refs: ['keeper', 'cat', 'boat'] },
  { n: 6, picture: 'The cat contentedly eating a scrap of fresh fish from a tin plate beside the warm stove, the keeper pouring tea.', refs: ['cat', 'keeper', 'lighthouse'] },
];
const shotFor = (r: (typeof REAL)[number]): Shot => shot(`s${r.n}`, { picture: r.picture, references: r.refs });
const promptOf = (n: number) => pictureRequest(film, shotFor(REAL[n - 1]!), '16:9').prompt;

describe('pictureRequest on the real film (shots as the planner wrote them)', () => {
  it('starts every picture with its own words', () => {
    for (const r of REAL) expect(promptOf(r.n).startsWith(r.picture)).toBe(true);
  });

  it('does not describe the lighthouse tower or cliff in shots 1 and 6, which show only a room and the stove', () => {
    for (const n of [1, 6]) {
      expect(promptOf(n)).not.toMatch(/tower|cliff|rocky/i);
      expect(promptOf(n)).not.toMatch(/lighthouse/i);
    }
  });

  it('does not mention the supply boat in shot 3, which shows the cat and the sea', () => {
    expect(promptOf(3)).not.toMatch(/boat|launch|crates/i);
  });

  it('describes the boat in the shot that names it, and not in shot 5, whose words never name the boat', () => {
    expect(promptOf(4)).toContain('The boat is a sturdy wooden launch');
    expect(promptOf(5)).not.toMatch(/boat|launch/i);
  });

  it('gives the cat its look in every shot that shows the cat, and the keeper where the keeper is shown', () => {
    for (const n of [1, 3, 5, 6]) expect(promptOf(n)).toContain('The cat is a scruffy gray tabby');
    expect(promptOf(2)).not.toContain('The cat is');
    for (const n of [2, 5, 6]) expect(promptOf(n)).toContain('The keeper is an older man');
    expect(promptOf(1)).not.toContain('The keeper is');
  });

  it('says night in every shot, since the request says each night', () => {
    for (const r of REAL) expect(promptOf(r.n)).toMatch(/night/i);
  });

  it('gives the lamplight of a room to the shots indoors and the night sky to the window', () => {
    expect(promptOf(1)).toContain('dark in the room, the only light warm lamplight');
    expect(promptOf(3)).toContain('the sky dark');
  });

  it('keeps the look, the framing and the no-words rule last', () => {
    const text = promptOf(1);
    expect(text.indexOf('Muted coastal tones')).toBeGreaterThan(text.indexOf('It is night'));
    expect(text.endsWith('No words, letters or logos in the picture.')).toBe(true);
  });
});

describe('referencesFor', () => {
  it('keeps the only person a shot lists, when its words name no reference', () => {
    const plain = project({ references: [{ id: 'owner', name: 'The owner', kind: 'person', look: 'woman, 50s', asset: null }] });
    expect(referencesFor(plain, shot('s', { picture: 'the bakery door at dawn', references: ['owner'] })).map((r) => r.id)).toEqual(['owner']);
  });

  it('keeps no reference a shot does not name, even one the shot lists', () => {
    expect(referencesFor(film, shotFor(REAL[0]!)).map((r) => r.id)).toEqual(['cat']);
  });
});
