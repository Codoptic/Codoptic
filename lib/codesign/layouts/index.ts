/**
 * Codesign layout library: named layouts with typed slots, themes, a chooser and the one tool description.
 *
 * How run.ts should call this (f6 builder):
 * 1. Put TOOL_DESCRIPTION in the tool's description, and expose one fill tool whose input is { layout, theme, size?, content }.
 *    The layout ids, theme ids and size keys are all in the description.
 * 2. Call fillLayout(layout, { theme, size, content }). When ok is false, return result.message to the model unchanged and
 *    let it retry. Do not add HTML of your own.
 * 3. When ok is true, merge result.tokens into the design's tokens (colour-*, font-*, radius-*, weight-*), append result.root
 *    as one board of result.kind, size result.w by result.h (or fluid when result.fluid), and register any picture assets it names.
 *    Font files are optional; Inter and JetBrains Mono are used when registered as design assets.
 * 4. For a whole deck, call choose({ kind: 'deck', slides, title, mood, ... }) first and offer its steps and theme as the plan.
 *    Layouts never repeat back to back, and dense and open slides alternate.
 * Nothing here writes sample words into a design: samples live in __tests__ only.
 *
 * Every theme names one shape language (round, angular, ruled or playful), and the drawing parts in parts.ts follow it:
 * icons, rings, sparklines, picture frames and a quiet placeholder for a missing picture. Parts draw in theme tokens only.
 * fillLayoutMeasured (fill.ts) does the same fill, then measures the drawn board in Chromium and steps overflowing text
 * down the type scale. Use it where a browser is available; fillLayout alone measures nothing.
 * Rules for slides are in __tests__/slide-rules.test.ts: the content covers most of the board, at most one thin rule,
 * at least three type sizes, and no two boards in a deck share a composition or background.
 */
export { LAYOUTS, findLayout, layoutIds, layoutsOf } from './catalogue';
export { THEMES, themeById } from './themes';
export { SIZES, SCALES, sizeOf } from './scale';
export { sizeFromWords } from './size-words';
export { fillLayout, stepFor, longestFor } from './fill';
export type { FillInput } from './fill';
export { choose, layoutOf } from './choose';
export type { BriefFacts, Choice } from './choose';
export { TOOL_DESCRIPTION, toolLines } from './tool';
export type { Family, Layout, Mood, SizeKey, SizeSpec, Theme, FillResult, FillOk, FillFail, SlotSpec } from './types';
