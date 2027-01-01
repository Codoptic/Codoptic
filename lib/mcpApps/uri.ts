import { CARD_MIME } from './constants';

/**
 * Reads a tool definition's card declaration: `_meta.ui.resourceUri`, which must be a ui:// address of plain characters.
 * Anything else is no card (the tool's text result is shown as before).
 */
const UI_URI = /^ui:\/\/[A-Za-z0-9._~/-]{1,480}$/;

export function cardUriOf(meta: unknown): string | undefined {
  const ui = uiMetaOf(meta);
  const uri = ui?.resourceUri;
  return typeof uri === 'string' && UI_URI.test(uri) && !uri.includes('..') ? uri : undefined;
}

/**
 * A tool the card may call. The specification (apps.mdx, "visibility defaults to [model, app] if omitted") makes an omitted
 * visibility visible to both, so only an explicit list without "app" keeps a tool from the card.
 */
export function isAppVisible(meta: unknown): boolean {
  const visibility = uiMetaOf(meta)?.visibility;
  if (visibility === undefined) return true;
  return Array.isArray(visibility) && visibility.includes('app');
}

/** A tool with app visibility only is hidden from the model. */
export function isAppOnly(meta: unknown): boolean {
  const visibility = uiMetaOf(meta)?.visibility;
  return Array.isArray(visibility) && visibility.length === 1 && visibility[0] === 'app';
}

/** A resource is a card only when its MIME type is the app type, and its body is HTML. */
export function isCardMime(mimeType: unknown): boolean {
  return typeof mimeType === 'string' && mimeType.toLowerCase().replace(/\s+/g, '') === CARD_MIME.replace(/\s+/g, '');
}

function uiMetaOf(meta: unknown): { resourceUri?: unknown; visibility?: unknown } | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const ui = (meta as Record<string, unknown>).ui;
  return ui && typeof ui === 'object' ? (ui as { resourceUri?: unknown; visibility?: unknown }) : undefined;
}
