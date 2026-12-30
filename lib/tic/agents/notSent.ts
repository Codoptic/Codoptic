/**
 * A send that certainly did not leave: refused before it connected, an invalid address, or not signed in. Only these
 * give the daily count back. Anything unclear keeps the count, because the mail may have gone.
 */
export class NotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSentError';
  }
}
