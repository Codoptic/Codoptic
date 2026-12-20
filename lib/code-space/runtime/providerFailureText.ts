/**
 * What the person reads when the model provider refuses a run (QA pass 3, the 400 for an unknown model). The gateway answers a model it does
 * not serve with a 400 whose text is "upstream_request_rejected" and nothing the person can act on, so the run said that and stopped. This
 * names the model and the next step, and keeps the provider's own words after it for whoever has to debug.
 */
const MODEL_REFUSED = /upstream_request_rejected|upstream rejected|no eligible upstream|model[_ ](?:is )?(?:not[_ ]found|unavailable)|unknown model|degraded function|does not exist or you do not have access/i;

export function describeProviderFailure(message: string, model: string | undefined): string {
  if (!MODEL_REFUSED.test(message)) return message;
  const name = model?.trim() ? `The model "${model.trim()}"` : 'The selected model';
  const detail = message.replace(/\s+/g, ' ').trim().slice(0, 240);
  return `${name} is not available from the provider right now, so the run could not start. Pick another model in the model menu and send the task again. Provider said: ${detail}`;
}
