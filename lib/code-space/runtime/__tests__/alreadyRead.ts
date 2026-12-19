/**
 * A `readFiles` set for tests that edit files but are not about the read-before-edit rule: every path counts as read.
 * The rule itself is tested in unreadEdit.test.ts.
 */
export function alreadyRead(): Set<string> {
  return new (class extends Set<string> {
    override has(): boolean {
      return true;
    }
  })();
}
