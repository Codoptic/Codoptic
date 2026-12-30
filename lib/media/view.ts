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
  routes: PictureRouteView[];
  localEndpoint: string;
  monthlyPaidCapUsd: number | null;
  spentThisMonthUsd: number;
}

const TIER_NOTE: Record<'local' | 'free' | 'paid', string> = {
  local: 'Runs on this Mac. Nothing leaves it.',
  free: 'Free through FreeRouter. The words are sent to FreeRouter.',
  paid: 'Paid. Each job asks you first, with its cost. The words are sent to the provider.',
};

export function picturesView(avail: Availability, settings: MediaSettings, spentThisMonthUsd: number): PicturesView {
  return {
    routes: modelStatus(avail).map(({ model, available, reason }) => ({
      id: model.id,
      label: model.label,
      tier: model.tier,
      ready: available,
      note: available ? TIER_NOTE[model.tier] : reason ?? 'Not ready.',
      price: model.perImageUsd === null ? 'price not known' : model.perImageUsd === 0 ? 'no charge' : `about $${model.perImageUsd} a picture`,
    })),
    localEndpoint: settings.localEndpoint ?? '',
    monthlyPaidCapUsd: settings.monthlyPaidCapUsd ?? null,
    spentThisMonthUsd,
  };
}
