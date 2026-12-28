'use client';

import { useState } from 'react';
import { Button, Dialog, Switch } from '@/components/ui';

export interface NewChatDialogProps {
  busy: boolean;
  onStart: (privateChat: boolean) => void;
  onClose: () => void;
}

/** Starts a new conversation. A switch makes it a private chat, and says plainly what that does and does not do. */
export function NewChatDialog({ busy, onStart, onClose }: NewChatDialogProps) {
  const [privateChat, setPrivateChat] = useState(false);
  return (
    <Dialog title="New chat" description="Tic starts with a clean conversation. Memory and tasks you already have still apply." onClose={onClose} width={480}>
      <div className="space-y-5">
        <Switch
          label="Private chat"
          hint="Tic will not learn from this chat or save memories from it."
          checked={privateChat}
          disabled={busy}
          onChange={setPrivateChat}
        />
        <div className="space-y-2 text-[15px] leading-6 text-ink-100">
          <p className="font-medium">A private chat:</p>
          <ul className="list-disc space-y-1 pl-5 text-ink-200">
            <li>is left out of History and search;</li>
            <li>is removed from this Mac when your next chat starts.</li>
          </ul>
          <p className="font-medium">It still:</p>
          <ul className="list-disc space-y-1 pl-5 text-ink-200">
            <li>does what you ask, and keeps tasks and routines;</li>
            <li>is listed in Activity, so you can see what Tic changed;</li>
            <li>is read by the model you chose while the chat is open. Private mail and files still go only to a model on this Mac.</li>
          </ul>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-11" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button tone="go" filled className="min-h-11" busy={busy} onClick={() => onStart(privateChat)}>Start chat</Button>
        </div>
      </div>
    </Dialog>
  );
}
