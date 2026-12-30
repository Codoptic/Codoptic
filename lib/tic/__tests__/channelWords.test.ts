/** Words a chat channel sends while Tic is working: a stop is only a stop when it is the whole message. */
import { describe, expect, it } from 'vitest';
import { isStopWords } from '../channelWords';

describe('isStopWords', () => {
  it.each(['stop', 'Stop', ' STOP. ', 'stop!', 'cancel', 'Cancel it', 'cancel that', 'never mind', 'Nevermind.', 'stop it', 'please stop', 'stop please'])(
    'treats %j alone as a stop',
    (text) => {
      expect(isStopWords(text)).toBe(true);
    },
  );

  it.each(["Don't stop", 'stop by the shop', 'cancel my 3pm', 'stop, the draft is wrong', 'do not cancel the meeting', '', 'stopping', 'never mind the price, use the other one'])(
    'does not treat %j as a stop',
    (text) => {
      expect(isStopWords(text)).toBe(false);
    },
  );
});
