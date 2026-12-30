/**
 * The one rule for the `to` list of a send. The connectors validate with it, and a grant reads a send's recipients with
 * the same parser, so a recipient the grant sees is the one the send would use.
 */
import { z } from 'zod';

export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+$/;

const address = z.string().trim().max(254).refine((value) => EMAIL.test(value), 'Give an email address.');
export const addressList = z.array(address).min(1).max(20).transform((list) => [...new Set(list)]);

/** The recipients of a send's `to` field, lowercased, or null when the field would be refused. Only `to` counts. */
export function toRecipients(input: unknown): string[] | null {
  const parsed = addressList.safeParse((input as { to?: unknown } | null)?.to);
  return parsed.success ? [...new Set(parsed.data.map((value) => value.toLowerCase()))] : null;
}
