/**
 * Limits and the one MIME type of an app card (MCP Apps extension). Client-safe: no Node imports.
 * A card is a view a connected app offers; everything it sends is data from outside the app (see frameGuard.ts).
 */
export const CARD_MIME = 'text/html;profile=mcp-app';
/** The largest view a card may load. Larger ones are refused with words, not cut. */
export const MAX_CARD_HTML_BYTES = 1024 * 1024;
/** Cards that can be live at once in a chat. An older card shows its text until its person opens it again. */
export const MAX_LIVE_CARDS = 3;
/** The fixed greatest height of a card on screen, in CSS pixels. A card cannot ask for more. */
export const CARD_MAX_HEIGHT_PX = 420;
/** The height a card has before it reports its own size (ui/notifications/size-changed), and the least it may be. */
export const CARD_START_HEIGHT_PX = 240;
export const CARD_MIN_HEIGHT_PX = 80;
/** The most size reports a card may make in one second; faster ones are ignored. */
export const CARD_SIZE_REPORTS_PER_SECOND = 4;
/** How long a card has to answer ui/resource-teardown before its frame is taken away anyway. */
export const TEARDOWN_WAIT_MS = 1000;
/** Messages a card may send in one second; more are dropped and counted. */
export const MAX_MESSAGES_PER_SECOND = 20;
/** The largest single message a card may send. */
export const MAX_MESSAGE_BYTES = 16 * 1024;
/** Text a card may put in the message box. It is set there; it is never sent by the card. */
export const MAX_DRAFT_CHARS = 4000;
/** Network hosts a card may ask for in one session. */
export const MAX_NETWORK_HOSTS = 8;
/** Questions of one card that wait for the person at once; a further one is refused. */
export const MAX_QUESTIONS_WAITING = 5;
/** After this many refusals in a row the card's questions are answered no, until it is opened again. */
export const MAX_REFUSALS = 3;
