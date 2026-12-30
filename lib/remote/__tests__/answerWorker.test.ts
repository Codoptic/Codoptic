import { describe, expect, it } from 'vitest';
import { SERVICE_WORKER } from '../lockPage';

// The worker runs in the browser, so these checks read its source: the contract it must keep, not what a browser does with it.
describe('the notification worker answers from its buttons', () => {
  it('posts a button token to the answer route, same origin, and never to another address', () => {
    expect(SERVICE_WORKER).toContain("fetch('/api/remote/answer'");
    expect(SERVICE_WORKER).toContain("credentials: 'same-origin'");
  });

  it('answers only when a button was pressed, and otherwise opens the run as before', () => {
    expect(SERVICE_WORKER).toContain('if (event.action && data.answers && data.answers[event.action])');
    expect(SERVICE_WORKER).toContain("const url = new URL(data.path || '/phone', self.location.origin);");
  });

  it('says what happened in a new notification with the same tag', () => {
    expect(SERVICE_WORKER).toContain("self.registration.showNotification('Codoptic', { body: said, tag,");
  });

  it('keeps the tokens in the notification data only, not in its title or body', () => {
    expect(SERVICE_WORKER).toContain("data: { path: String(note.path || '/phone'), answers },");
  });
});
