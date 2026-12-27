import type { AnalyticsTheme } from './types';
import { snakeCrawl } from './snake';
import { isoSkyline } from './iso';
import { pixelGarden } from './garden';
import { constellation } from './constellation';
import { synthwaveTerrain } from './terrain';
import { lapRace } from './race';
import { rocketAscent } from './rocket';
import { basicTheme } from './basic';

/** Every theme, in the order the picker shows them. Snake Crawl is the default, whatever comes first. Another theme is added here and nowhere else. */
export const THEMES: readonly AnalyticsTheme[] = [basicTheme, snakeCrawl, isoSkyline, pixelGarden, constellation, synthwaveTerrain, lapRace, rocketAscent];

export const DEFAULT_THEME_ID = 'snake';

export function themeById(id: string | null | undefined): AnalyticsTheme {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
}

export type { AnalyticsTheme, StageProps, ChartStyle } from './types';
