/**
 * A server's form question (elicitation, form mode) to the person. A question that asks for a password, token, key or code is
 * refused outright: such a value never goes through a form, it is entered in the Keychain-backed settings. Any other question is
 * declined for now, because this build has no answer card for it; the server is told so, and nothing is filled in on the person's
 * behalf.
 */

export interface ElicitationOutcome {
  action: 'decline' | 'cancel';
  /** Why, for the model's record. Never contains the server's text beyond the field names. */
  reason: string;
}

const SECRET_FIELD = /pass(word|code|phrase)?|token|secret|api.?key|credential|\bpin\b|\botp\b|verification.?code|one.?time/i;

export function answerElicitation(params: { message?: unknown; requestedSchema?: unknown }): ElicitationOutcome {
  const schema = params.requestedSchema && typeof params.requestedSchema === 'object' ? (params.requestedSchema as Record<string, unknown>) : {};
  const properties = schema.properties && typeof schema.properties === 'object' ? (schema.properties as Record<string, Record<string, unknown>>) : {};
  const asksForSecret = Object.entries(properties).some(([name, field]) => SECRET_FIELD.test(name) || field.format === 'password' || SECRET_FIELD.test(String(field.title ?? '')));
  if (asksForSecret) return { action: 'decline', reason: 'the server asked for a password, token or code in a form; that is refused, enter it in the tool server settings instead' };
  return { action: 'decline', reason: 'the server asked a question in a form, which this build cannot answer yet' };
}
