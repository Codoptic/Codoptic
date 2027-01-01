/**
 * The one line in Needs you for comments on shared links: "3 comments on Spring menu", per design, counted over its open links.
 * It opens the design, where the panel lists the comments by board. Not on the phone: sharing is not offered there in this version.
 */
import type { NeedItem } from '@/lib/needsYou/types';
import { commentsByDesign } from './store';

export function shareCommentNeeds(now = Date.now()): NeedItem[] {
  return commentsByDesign(now).map((row) => {
    const title = row.title.trim() || 'Untitled design';
    return {
      id: `share-comments:${row.designId}`,
      group: 'ready',
      kind: 'share_comments',
      who: 'Shared link',
      what: `${row.count} ${row.count === 1 ? 'comment' : 'comments'} on ${title}`,
      since: row.at,
      at: row.at,
      href: `/codesign/${encodeURIComponent(row.designId)}`,
      dismissable: true,
    };
  });
}
