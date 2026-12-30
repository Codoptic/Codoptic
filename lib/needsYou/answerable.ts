/**
 * Whether an approval can be answered from a list or a notification. A passkey, a Mac-only setup, a question with fields,
 * or a request that is yours goes to the run instead. The Needs list and the phone's notification buttons both use this.
 */
export function approvalAnswerable(need: { atMac?: boolean; critical?: boolean; yours?: boolean; form?: unknown }): boolean {
  return !need.atMac && !need.critical && !need.yours && !need.form;
}
