/**
 * Thirteen complete themes. Every text colour is checked against its background (WCAG AA, see __tests__/themes.test.ts).
 * Fonts are stacks only: nothing is downloaded. Inter, Source Serif 4 and JetBrains Mono come first when present, then
 * faces that ship with macOS. Accents used for text are ink-safe; accent3 is for fills and charts only.
 */
import type { Theme } from './types';

const INTER = 'Inter, "Helvetica Neue", Helvetica, Arial, sans-serif';
const HELVETICA = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const SOURCE_SERIF = '"Source Serif 4", Charter, Georgia, "Times New Roman", serif';
const CHARTER = 'Charter, "Bitstream Charter", Georgia, serif';
const IOWAN = '"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif';
const DIDOT = 'Didot, "Bodoni 72", "Times New Roman", serif';
const AVENIR = '"Avenir Next", Avenir, "Helvetica Neue", Helvetica, Arial, sans-serif';
const GILL = '"Gill Sans", "Gill Sans MT", Calibri, Arial, sans-serif';
const FUTURA = 'Futura, "Century Gothic", "Trebuchet MS", Arial, sans-serif';
const JETBRAINS = '"JetBrains Mono", Menlo, Monaco, Consolas, "Courier New", monospace';

const RADIUS = { sm: 2, md: 6, lg: 14, pill: 999 };
const WEIGHT = { hairline: 1, rule: 2, heavy: 6 };

export const THEMES: Theme[] = [
  {
    id: 'paper-serif',
    name: 'Paper serif',
    mode: 'light',
    mood: ['serious', 'calm'],
    feel: 'Warm paper, a serif headline and rust accents. Reads like a well-set annual report.',
    shape: 'round',
    colours: {
      paper: '#f5f1e8', surface: '#fffdf8', ink: '#1d1b17', muted: '#5a5447', line: '#d6cdba',
      accent: '#9a3b1f', onAccent: '#fff8f0', accent2: '#2f5d50', onAccent2: '#ffffff', accent3: '#c99a3c', onAccent3: '#1d1b17', danger: '#b3261e',
      chart: ['#9a3b1f', '#2f5d50', '#a9781f', '#5a5447', '#55697c', '#94604a'],
    },
    fonts: { display: SOURCE_SERIF, body: INTER, mono: JETBRAINS },
    face: { display: { weight: 600, tracking: -0.01 }, body: { weight: 400, tracking: 0 } },
    radius: RADIUS, weight: WEIGHT,
  },
  {
    id: 'harbour-cool',
    name: 'Harbour cool',
    mode: 'light',
    mood: ['serious', 'calm'],
    feel: 'Cool grey paper, a deep navy and a teal accent. Clear, financial, calm.',
    shape: 'ruled',
    colours: {
      paper: '#f2f5f8', surface: '#ffffff', ink: '#0e1c2a', muted: '#4a5a6b', line: '#c9d5df',
      accent: '#0b6679', onAccent: '#ffffff', accent2: '#1f3b6b', onAccent2: '#ffffff', accent3: '#d9982f', onAccent3: '#0e1c2a', danger: '#b3261e',
      chart: ['#0b6679', '#1f3b6b', '#a86d12', '#3d7f8e', '#5b6f88', '#b8674c'],
    },
    fonts: { display: INTER, body: INTER, mono: JETBRAINS },
    face: { display: { weight: 650, tracking: -0.025 }, body: { weight: 400, tracking: 0 } },
    radius: RADIUS, weight: WEIGHT,
  },
  {
    id: 'night-ink',
    name: 'Night ink',
    mode: 'dark',
    mood: ['serious', 'bold'],
    feel: 'Near-black navy, ivory type, an amber accent. Serious, a little theatrical.',
    shape: 'angular',
    colours: {
      paper: '#101418', surface: '#1a2028', ink: '#f2ede4', muted: '#aab1b9', line: '#2d3641',
      accent: '#eab24e', onAccent: '#15110a', accent2: '#86c3d4', onAccent2: '#0d1a20', accent3: '#de7b70', onAccent3: '#1a0d0b', danger: '#ff8a80',
      chart: ['#eab24e', '#86c3d4', '#de7b70', '#aab1b9', '#9fd6a6', '#c7a6e6'],
    },
    fonts: { display: DIDOT, body: AVENIR, mono: JETBRAINS },
    face: { display: { weight: 400, tracking: -0.01 }, body: { weight: 400, tracking: 0 } },
    radius: RADIUS, weight: WEIGHT,
  },
  {
    id: 'high-contrast',
    name: 'High contrast',
    mode: 'light',
    mood: ['bold', 'serious'],
    feel: 'Pure white and black, one blue, one red. Built to be read from the back of a room.',
    shape: 'angular',
    colours: {
      paper: '#ffffff', surface: '#ffffff', ink: '#000000', muted: '#333333', line: '#000000',
      accent: '#0047c2', onAccent: '#ffffff', accent2: '#c4001d', onAccent2: '#ffffff', accent3: '#ffd60a', onAccent3: '#000000', danger: '#b3261e',
      chart: ['#000000', '#0047c2', '#c4001d', '#4d4d4d', '#0a7a3d', '#8a5a00'],
    },
    fonts: { display: HELVETICA, body: HELVETICA, mono: JETBRAINS },
    face: { display: { weight: 800, tracking: -0.03 }, body: { weight: 500, tracking: 0 } },
    radius: { sm: 0, md: 0, lg: 0, pill: 999 }, weight: { hairline: 2, rule: 4, heavy: 10 },
  },
  {
    id: 'citrus-play',
    name: 'Citrus play',
    mode: 'light',
    mood: ['playful', 'bold'],
    feel: 'Cream paper, tomato and teal, a round geometric headline. Friendly and loud on purpose.',
    shape: 'playful',
    colours: {
      paper: '#fff5e6', surface: '#ffffff', ink: '#241a2e', muted: '#5b4d63', line: '#efd7b3',
      accent: '#c4370b', onAccent: '#ffffff', accent2: '#0c7463', onAccent2: '#ffffff', accent3: '#f5b700', onAccent3: '#241a2e', danger: '#b3261e',
      chart: ['#c4370b', '#0c7463', '#b57f00', '#5b4d63', '#3f73c4', '#b8456c'],
    },
    fonts: { display: FUTURA, body: AVENIR, mono: JETBRAINS },
    face: { display: { weight: 700, tracking: -0.01 }, body: { weight: 500, tracking: 0 } },
    radius: { sm: 6, md: 16, lg: 28, pill: 999 }, weight: { hairline: 1.5, rule: 3, heavy: 8 },
  },
  {
    id: 'meadow',
    name: 'Meadow',
    mode: 'light',
    mood: ['calm', 'serious'],
    feel: 'Soft green-white paper, deep green and a brown. Natural, patient, gentle.',
    shape: 'round',
    colours: {
      paper: '#f3f6ef', surface: '#ffffff', ink: '#1b2a1f', muted: '#51604f', line: '#d3dccb',
      accent: '#2c6a38', onAccent: '#ffffff', accent2: '#7d5226', onAccent2: '#ffffff', accent3: '#d8c565', onAccent3: '#1b2a1f', danger: '#b3261e',
      chart: ['#2c6a38', '#7d5226', '#8f7d1e', '#51604f', '#4e8aa3', '#a0573f'],
    },
    fonts: { display: CHARTER, body: HELVETICA, mono: JETBRAINS },
    face: { display: { weight: 400, tracking: -0.005 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 4, md: 10, lg: 20, pill: 999 }, weight: WEIGHT,
  },
  {
    id: 'terracotta-sand',
    name: 'Terracotta sand',
    mode: 'light',
    mood: ['calm', 'serious'],
    feel: 'Sand and clay tones with a classic old-style serif. Hospitable and crafted.',
    shape: 'round',
    colours: {
      paper: '#f7efe5', surface: '#fffaf4', ink: '#2b1d16', muted: '#6a5246', line: '#e0cdbd',
      accent: '#a2442a', onAccent: '#ffffff', accent2: '#3d5a48', onAccent2: '#ffffff', accent3: '#e5b374', onAccent3: '#2b1d16', danger: '#b3261e',
      chart: ['#a2442a', '#3d5a48', '#a86f2c', '#6a5246', '#5f7c95', '#9a5a44'],
    },
    fonts: { display: IOWAN, body: HELVETICA, mono: JETBRAINS },
    face: { display: { weight: 400, tracking: 0 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 2, md: 4, lg: 10, pill: 999 }, weight: WEIGHT,
  },
  {
    id: 'signal-dark',
    name: 'Signal dark',
    mode: 'dark',
    mood: ['technical', 'bold'],
    feel: 'Black-green board, lime and mint, a monospace body. Engineering status screen.',
    shape: 'angular',
    colours: {
      paper: '#0c0f0b', surface: '#161b15', ink: '#e7f5cf', muted: '#9cab92', line: '#2b3428',
      accent: '#b8f23e', onAccent: '#0c0f0b', accent2: '#4fd6c8', onAccent2: '#06201d', accent3: '#ff8f52', onAccent3: '#1d0c04', danger: '#ff8a80',
      chart: ['#b8f23e', '#4fd6c8', '#ff8f52', '#9cab92', '#7fb2ff', '#e58fd0'],
    },
    fonts: { display: HELVETICA, body: JETBRAINS, mono: JETBRAINS },
    face: { display: { weight: 700, tracking: -0.02 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 0, md: 4, lg: 8, pill: 999 }, weight: { hairline: 1, rule: 1.5, heavy: 4 },
  },
  {
    id: 'blush-studio',
    name: 'Blush studio',
    mode: 'light',
    mood: ['playful', 'calm'],
    feel: 'Blush paper, plum and teal, a friendly sans. Boutique, soft, personal.',
    shape: 'playful',
    colours: {
      paper: '#fbf0ee', surface: '#ffffff', ink: '#2e1c26', muted: '#6b5461', line: '#efd5d3',
      accent: '#9b2f5e', onAccent: '#ffffff', accent2: '#23706b', onAccent2: '#ffffff', accent3: '#f1b5a2', onAccent3: '#2e1c26', danger: '#b3261e',
      chart: ['#9b2f5e', '#23706b', '#b8604d', '#6b5461', '#5a7fb0', '#9e6f10'],
    },
    fonts: { display: AVENIR, body: AVENIR, mono: JETBRAINS },
    face: { display: { weight: 700, tracking: -0.02 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 8, md: 18, lg: 32, pill: 999 }, weight: { hairline: 1, rule: 2, heavy: 6 },
  },
  {
    id: 'ocean-deep',
    name: 'Ocean deep',
    mode: 'dark',
    mood: ['calm', 'serious'],
    feel: 'Deep teal, pale aqua type and a sand accent. Quiet, spacious, cinematic.',
    shape: 'round',
    colours: {
      paper: '#0b2330', surface: '#12303f', ink: '#e8f4f6', muted: '#a6c4cc', line: '#22495a',
      accent: '#5fd0c2', onAccent: '#06202a', accent2: '#f2b880', onAccent2: '#2a1a0c', accent3: '#8fb4ff', onAccent3: '#0a1a33', danger: '#ff8a80',
      chart: ['#5fd0c2', '#f2b880', '#8fb4ff', '#a6c4cc', '#d68fb0', '#b9e07a'],
    },
    fonts: { display: GILL, body: GILL, mono: JETBRAINS },
    face: { display: { weight: 400, tracking: 0.005 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 2, md: 8, lg: 14, pill: 999 }, weight: WEIGHT,
  },
  {
    id: 'plain-corporate',
    name: 'Plain corporate',
    mode: 'light',
    mood: ['serious', 'calm'],
    feel: 'White and light grey, one clear blue and a green. The default for a board pack.',
    shape: 'ruled',
    colours: {
      paper: '#ffffff', surface: '#f4f5f7', ink: '#14171c', muted: '#4f5762', line: '#dfe3e8',
      accent: '#1c5ccc', onAccent: '#ffffff', accent2: '#0d7558', onAccent2: '#ffffff', accent3: '#e0a12a', onAccent3: '#14171c', danger: '#b3261e',
      chart: ['#1c5ccc', '#0d7558', '#a8730a', '#4f5762', '#4a64b8', '#c4553f'],
    },
    fonts: { display: INTER, body: INTER, mono: JETBRAINS },
    face: { display: { weight: 700, tracking: -0.03 }, body: { weight: 400, tracking: 0 } },
    radius: RADIUS, weight: WEIGHT,
  },
  {
    id: 'sunset-dark',
    name: 'Sunset dark',
    mode: 'dark',
    mood: ['bold', 'playful'],
    feel: 'Aubergine night, coral and gold, a geometric display. Loud, warm, confident.',
    shape: 'playful',
    colours: {
      paper: '#1a1120', surface: '#261a2d', ink: '#fff1e6', muted: '#cbb5c2', line: '#3d2c45',
      accent: '#ff8061', onAccent: '#1d0d08', accent2: '#ffc857', onAccent2: '#1f1505', accent3: '#6fd6ff', onAccent3: '#05202b', danger: '#ff8a80',
      chart: ['#ff8061', '#ffc857', '#6fd6ff', '#cbb5c2', '#b9e47b', '#e07ad0'],
    },
    fonts: { display: FUTURA, body: AVENIR, mono: JETBRAINS },
    face: { display: { weight: 700, tracking: -0.015 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 4, md: 12, lg: 24, pill: 999 }, weight: { hairline: 1, rule: 2, heavy: 7 },
  },
  {
    id: 'paper-mono',
    name: 'Paper mono',
    mode: 'light',
    mood: ['technical', 'serious'],
    feel: 'Off-white, black ink and a blue-red pair, with a monospace body. Field notes and specs.',
    shape: 'ruled',
    colours: {
      paper: '#fafaf6', surface: '#ffffff', ink: '#111111', muted: '#4f4f4a', line: '#d7d7d0',
      accent: '#0b3fbf', onAccent: '#ffffff', accent2: '#a8102a', onAccent2: '#ffffff', accent3: '#e4e4d9', onAccent3: '#111111', danger: '#b3261e',
      chart: ['#0b3fbf', '#a8102a', '#111111', '#4f4f4a', '#2c7a52', '#8a6a1f'],
    },
    fonts: { display: INTER, body: JETBRAINS, mono: JETBRAINS },
    face: { display: { weight: 650, tracking: -0.02 }, body: { weight: 400, tracking: 0 } },
    radius: { sm: 0, md: 2, lg: 4, pill: 999 }, weight: { hairline: 1, rule: 1, heavy: 3 },
  },
];

export function themeById(id: string): Theme | undefined {
  return THEMES.find((t) => t.id === id);
}
