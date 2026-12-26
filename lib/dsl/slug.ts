/**
 * The id a node or group gets from its name. Letters from any script are kept, so 支付 and 订单 stay two ids
 * instead of both becoming "node" and shifting when a node is added above them.
 */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/\|/g, '-')
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'node';
}
