import type { CodeReview } from '@/lib/code-space/runtime/codeReview';

/** What the phone may see of a review. The folder stays on the Mac. */
export function phoneReview(review: CodeReview) {
  const { pid: _pid, projectRoot: _root, ...rest } = review;
  return rest;
}
