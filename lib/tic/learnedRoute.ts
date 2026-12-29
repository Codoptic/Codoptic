/**
 * Which one chat channel gets a learned fact, so that no fact is sent to two channels. The channel the words came from wins when
 * it is set up; otherwise Telegram, the first chat channel; otherwise Slack. Nothing is sent when neither is set up.
 */
export function learnedChannel(input: { fromSlack: boolean; telegram: boolean; slack: boolean }): 'slack' | 'telegram' | null {
  if (input.fromSlack && input.slack) return 'slack';
  if (input.telegram) return 'telegram';
  if (input.slack) return 'slack';
  return null;
}
