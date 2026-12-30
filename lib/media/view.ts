/** What the Pictures settings section shows: each route, why it is or is not ready, the cap and this month's spend. */
import { modelStatus, type Availability } from './catalog';
import type { MediaSettings } from './settings';

export interface PictureRouteView {
  id: string;
  label: string;
  tier: 'local' | 'free' | 'paid';
  ready: boolean;
  /** Plain words: why it is not ready, or what it costs when ready. */
  note: string;
  price: string;
}

export interface PicturesView {
  now: NowLine;
  routes: PictureRouteView[];
  localEndpoint: string;
  monthlyPaidCapUsd: number | null;
  spentThisMonthUsd: number;
}

/** The first line of the section: the model used now and its cost, or the one first step when none is ready. */
export interface NowLine { ready: boolean; text: string | null; firstStep: string | null }

export function nowLineOf(routes: Array<{ label: string; tier: 'local' | 'free' | 'paid'; ready: boolean; price: string }>): NowLine {
  const used = routes.find((route) => route.ready);
  if (used) return { ready: true, text: `Pictures are made with ${used.label}: ${used.price}.`, firstStep: null };
  const freeOff = routes.some((route) => route.tier === 'free' && !route.ready);
  const firstStep = freeOff
    ? 'Add a FreeRouter key in Models and keys. It gives free pictures.'
    : 'Add a key for a paid picture model in Models and keys. Paid pictures ask you each time.';
  return { ready: false, text: 'No picture model is ready yet, so Codoptic cannot make a picture.', firstStep };
}

const TIER_NOTE: Record<'local' | 'free' | 'paid', string> = {
  local: 'Runs on this Mac. Nothing leaves it.',
  free: 'Free through FreeRouter. The words are sent to FreeRouter.',
  paid: 'Paid. Each job asks you first, with its cost. The words are sent to the provider.',
};

export function picturesView(avail: Availability, settings: MediaSettings, spentThisMonthUsd: number): PicturesView {
  const routes = modelStatus(avail).map(({ model, available, reason }) => ({
      id: model.id,
      label: model.label,
      tier: model.tier,
      ready: available,
      note: available ? TIER_NOTE[model.tier] : reason ?? 'Not ready.',
      price: model.perImageUsd === null ? 'price not known' : model.perImageUsd === 0 ? 'no charge' : `about $${model.perImageUsd} a picture`,
  }));
  return {
    now: nowLineOf(routes),
    routes,
    localEndpoint: settings.localEndpoint ?? '',
    monthlyPaidCapUsd: settings.monthlyPaidCapUsd ?? null,
    spentThisMonthUsd,
  };
}
