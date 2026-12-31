/**
 * The two real plans a free model wrote (costudio-real/plan-1 and plan-2, 31 December 2026), as recorded: the words only.
 * Replay tests run the new checks on them, so each fault the brief names is shown on real output. Made-up story and bakery words.
 */
export interface Recorded { name: string; title: string; idea: string; purpose: string; audience: string; look: string; shots: Array<{ name: string; picture: string; line: string; title: string | null; seconds: number; move: string }> }
export const RECORDED: Recorded[] = [
  {
    "name": "plan-1",
    "title": "Hill Street Bakery",
    "idea": "Make a 30 second advert for Hill Street Bakery. We bake sourdough and rye every morning and open 6am to 2pm on Hill Street.",
    "purpose": "Promote Hill Street Bakery's freshly baked sourdough, rye, and daily hours",
    "audience": "Bread lovers and early risers",
    "look": "Warm, artisanal, rustic morning bakery vibes with golden morning light",
    "shots": [
      {
        "name": "hook",
        "picture": "Golden crusty loaves of freshly baked bread resting on a rustic wooden counter bathed in morning light",
        "line": "Freshly baked bread waiting for you every morning on Hill Street.",
        "title": "Fresh Every Morning",
        "seconds": 5,
        "move": "push_in"
      },
      {
        "name": "problem",
        "picture": "A close up of scored raw sourdough dough ready for the oven",
        "line": "You want real sourdough and rye that are baked fresh daily.",
        "title": null,
        "seconds": 5,
        "move": "pan_right"
      },
      {
        "name": "product",
        "picture": "An artisanal baker placing a sourdough loaf into a hot stone oven",
        "line": "We bake sourdough and rye every morning at Hill Street Bakery.",
        "title": null,
        "seconds": 5,
        "move": "hold"
      },
      {
        "name": "proof",
        "picture": "A steaming loaf of rye bread sliced open to show the soft crumb",
        "line": "Fresh sourdough and rye baked every single morning.",
        "title": null,
        "seconds": 5,
        "move": "pull_out"
      },
      {
        "name": "detail",
        "picture": "Flour dusted lightly over a wooden baker's table with warm sunlight streaming across",
        "line": "Crafted with care and baked fresh to start your day right.",
        "title": null,
        "seconds": 5,
        "move": "pan_left"
      },
      {
        "name": "call",
        "picture": "A welcoming bakery storefront sign on Hill Street in the morning light",
        "line": "Visit us on Hill Street, open 6am to 2pm.",
        "title": "Open 6am to 2pm",
        "seconds": 5,
        "move": "hold"
      }
    ]
  },
  {
    "name": "plan-2",
    "title": "The Lighthouse Keeper's Cat",
    "idea": "A short story for my kids about a lighthouse keeper's cat who guides a lost fishing boat home in the fog. About 45 seconds.",
    "purpose": "Tell a short story about a lighthouse keeper's cat who guides a lost fishing boat home in the fog.",
    "audience": "Kids",
    "look": "Warm storybook illustration style, cozy and atmospheric",
    "shots": [
      {
        "name": "hook",
        "picture": "A fluffy ginger cat sitting on a high lighthouse windowsill, looking out at a dense gray fog rolling over the dark sea.",
        "line": "High above the crashing waves, Barnaby the cat watched the thick fog roll in.",
        "title": "The Fog Rolls In",
        "seconds": 5,
        "move": "push_in"
      },
      {
        "name": "detail_1",
        "picture": "A close-up of a warm brass lantern mechanism glowing brightly inside the glass lens.",
        "line": "Every evening, Barnaby helped keep the great lamp burning bright.",
        "title": null,
        "seconds": 5,
        "move": "pan_right"
      },
      {
        "name": "problem",
        "picture": "A wooden fishing boat drifting alone on a dark, misty sea, its small yellow cabin light barely cutting through the fog.",
        "line": "Out on the dark water, a small fishing boat was lost in mist.",
        "title": null,
        "seconds": 5,
        "move": "hold"
      },
      {
        "name": "detail_2",
        "picture": "An old fisherman in a yellow raincoat holding the steering wheel tight, squinting anxiously into the white fog.",
        "line": "The captain strained his eyes, searching for the rocky shore.",
        "title": null,
        "seconds": 5,
        "move": "pull_out"
      },
      {
        "name": "product",
        "picture": "The ginger cat standing up tall on the windowsill, ears pricked forward as he listens intently.",
        "line": "Barnaby heard the distant foghorn and knew he had to lead them home.",
        "title": null,
        "seconds": 5,
        "move": "pan_left"
      },
      {
        "name": "detail_3",
        "picture": "The cat walking carefully along the high stone balcony of the lighthouse, holding a small glowing lantern in his mouth.",
        "line": "With a swift leap, he carried his glowing lantern out onto the gallery.",
        "title": null,
        "seconds": 5,
        "move": "tilt_up"
      },
      {
        "name": "detail_4",
        "picture": "Bright green cat eyes glowing softly in the dark next to a shining beam of light cutting through the fog.",
        "line": "He blinked his bright green eyes and flashed the light through the dark.",
        "title": null,
        "seconds": 5,
        "move": "push_in"
      },
      {
        "name": "detail_5",
        "picture": "A strong golden beam of light stretching across the dark water, illuminating the path to safety.",
        "line": "The beam cut a golden path straight across the churning waves.",
        "title": null,
        "seconds": 5,
        "move": "pan_right"
      },
      {
        "name": "call",
        "picture": "The small fishing boat safely tied to the wooden dock below the tall, glowing lighthouse.",
        "line": "Following Barnaby's steady light, the boat safely reached the harbor.",
        "title": "Safe Harbor",
        "seconds": 5,
        "move": "hold"
      }
    ]
  }
];
