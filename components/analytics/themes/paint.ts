/**
 * What the drawn themes share: lit balls, glows, glass tiles and shadows. Each is painted once into a small picture of its own and
 * then only copied, so a frame with hundreds of them stays cheap. Light comes from the top left in every theme.
 */

const SPRITE = 128;
const sprites = new Map<string, HTMLCanvasElement>();

function sprite(key: string, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const known = sprites.get(key);
  if (known) return known;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SPRITE;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx);
  sprites.set(key, canvas);
  return canvas;
}

function channels(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `hex` moved towards white (`by` above 0) or black (below 0), by up to 1. */
export function shade(hex: string, by: number, alpha = 1): string {
  const to = by > 0 ? 255 : 0;
  const k = Math.min(1, Math.abs(by));
  const [r, g, b] = channels(hex).map((v) => Math.round(v + (to - v) * k));
  return `rgba(${r},${g},${b},${alpha})`;
}

const at = (ctx: CanvasRenderingContext2D, picture: HTMLCanvasElement, x: number, y: number, r: number, alpha: number, ry = r) => {
  if (alpha <= 0 || r <= 0) return;
  const before = ctx.globalAlpha;
  ctx.globalAlpha = before * Math.min(1, alpha);
  ctx.drawImage(picture, x - r, y - ry, r * 2, ry * 2);
  ctx.globalAlpha = before;
};

/** A lit ball of radius `r`. */
export function ball(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, alpha = 1): void {
  at(ctx, sprite(`ball:${colour}`, (c) => {
    const m = SPRITE / 2;
    const g = c.createRadialGradient(m * 0.66, m * 0.58, m * 0.04, m, m, m);
    g.addColorStop(0, shade(colour, 0.72));
    g.addColorStop(0.22, shade(colour, 0.3));
    g.addColorStop(0.6, colour);
    g.addColorStop(0.9, shade(colour, -0.38));
    g.addColorStop(1, shade(colour, -0.5));
    c.fillStyle = g;
    c.beginPath();
    c.arc(m, m, m - 1, 0, Math.PI * 2);
    c.fill();
  }), x, y, r, alpha);
}

/** Light around a point, fading to nothing at `r`. */
export function glow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string, alpha = 1, ry = r): void {
  at(ctx, sprite(`glow:${colour}`, (c) => {
    const m = SPRITE / 2;
    const g = c.createRadialGradient(m, m, 0, m, m, m);
    g.addColorStop(0, shade(colour, 0.25, 0.85));
    g.addColorStop(0.25, shade(colour, 0, 0.42));
    g.addColorStop(0.6, shade(colour, 0, 0.1));
    g.addColorStop(1, shade(colour, 0, 0));
    c.fillStyle = g;
    c.fillRect(0, 0, SPRITE, SPRITE);
  }), x, y, r, alpha, ry);
}

/** A soft shadow under something of radius `r`. */
export function shadow(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha = 0.35, ry = r): void {
  glow(ctx, x, y, r, '#04050c', alpha * 1.6, ry);
}

/** A glass tile with a lit upper edge, `size` across. */
export function tile(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, colour: string, alpha = 1): void {
  at(ctx, sprite(`tile:${colour}`, (c) => {
    const s = SPRITE;
    const round = s * 0.24;
    const g = c.createLinearGradient(0, 0, s * 0.45, s);
    g.addColorStop(0, shade(colour, 0.34));
    g.addColorStop(0.45, colour);
    g.addColorStop(1, shade(colour, -0.34));
    c.fillStyle = g;
    c.beginPath();
    c.roundRect(2, 2, s - 4, s - 4, round);
    c.fill();
    const sheen = c.createLinearGradient(0, 0, 0, s * 0.5);
    sheen.addColorStop(0, 'rgba(255,255,255,0.42)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = sheen;
    c.beginPath();
    c.roundRect(s * 0.09, s * 0.07, s * 0.82, s * 0.42, round * 0.8);
    c.fill();
    c.strokeStyle = shade(colour, 0.5, 0.5);
    c.lineWidth = 3;
    c.beginPath();
    c.roundRect(3.5, 3.5, s - 7, s - 7, round);
    c.stroke();
  }), x, y, size / 2, alpha);
}

/** 0 to 1, quick at first and settling at the end. */
export const easeOut = (k: number): number => 1 - (1 - Math.min(1, Math.max(0, k))) ** 3;

/** The same number for the same seed, 0 to 1: scenery stays where it is between frames. */
export function noise(seed: number): number {
  const v = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}

/** The label beside a picked day, kept inside the stage. */
export function dayLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, ink: { panel: string; rule: string; text: string }): void {
  ctx.font = '13px Inter, system-ui, sans-serif';
  const width = ctx.measureText(text).width + 18;
  const left = Math.max(6, Math.min(w - width - 6, x - width / 2));
  const top = y - 32 > 4 ? y - 32 : y + 10;
  ctx.fillStyle = ink.panel;
  ctx.strokeStyle = ink.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(left, top, width, 26, 7);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = ink.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + 9, top + 13.5);
}
