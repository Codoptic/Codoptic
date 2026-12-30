import type { SampleDesign } from './types';
import { app } from './app';
import { deck } from './deck';
import { landing } from './landing';
import { poster } from './poster';
import { report } from './report';

/** The five hand-written samples. Each runs through the reader, the checks, the drawing and the exports. */
export const SAMPLES: SampleDesign[] = [deck, landing, app, poster, report];
