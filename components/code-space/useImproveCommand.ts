'use client';

import { useRef, useState } from 'react';
import { useDiagramStore } from '@/lib/state/store';
import { getProviderDefaultModel } from '@/lib/agent/utils/provider-models';
import { getApiKey } from './workspace/helpers';
import { proposeImproveCard, type ImproveCardProposal, type ImproveProvider } from '@/lib/code-space/client/improveRequests';

/** The open /improve card: the proposal, the folder and chat it belongs to, and whether the model is still being asked. */
export interface OpenImproveCard {
  card: ImproveCardProposal;
  root: string;
  name: string;
  sessionId: string;
  provider: ImproveProvider;
  requestId: number;
  pending: boolean;
  /** The conversation was made by this /improve, in a new chat: closing the card without starting removes it. */
  createdChat?: boolean;
}

/** What the improve command needs from the message box: it is emptied for a sent command, and gets a sentence back. */
export interface ImproveBox {
  empty: () => void;
  restore: (sentence: string) => void;
}

/**
 * The /improve card of a chat, and the model's settings for it. The card shows at once with "Working out the measure..."; the
 * answer fills the fields the person has not typed into. Closing the card gives its sentence back to the box.
 */
export function useImproveCommand({
  projectRootPath,
  sessionId,
  setReviewNotice,
  box,
  startConversation,
  dropConversation,
}: {
  projectRootPath: string | null | undefined;
  sessionId: string | undefined;
  setReviewNotice: (notice: { text: string } | null) => void;
  box: ImproveBox;
  /** Makes a conversation the way the first message does, for /improve typed in a new chat (V2_J point 2). */
  startConversation?: () => string | undefined;
  /** Removes a conversation that was made for a card and never started. */
  dropConversation?: (sessionId: string) => void;
}) {
  const [improveTick, setImproveTick] = useState(0);
  const [improveCard, setImproveCard] = useState<OpenImproveCard | null>(null);
  const improveRequests = useRef(0);

  /** The model, as a number goal's proposal asks for it. */
  const improveProviderInfo = (): ImproveProvider => {
    const { provider } = useDiagramStore.getState();
    return { providerId: provider.provider, model: provider.customModel?.trim() || provider.model || getProviderDefaultModel(provider.provider), apiKey: provider.apiKey || getApiKey(provider.provider) || '' };
  };

  /**
   * /improve <sentence>: the card at once, with "Working out the measure...". The answer fills the fields the person has not typed
   * into. The box is emptied as for any sent command; closing the card puts the sentence back.
   */
  const runImproveCommand = (sentence: string) => {
    if (!projectRootPath) return setReviewNotice({ text: 'Open a folder to improve a number.' });
    // The goal belongs to a conversation. In a new chat the conversation is made here, as the first message would make it.
    const madeChat = sessionId ? undefined : startConversation?.();
    const chat = sessionId ?? madeChat;
    if (!chat) return setReviewNotice({ text: 'Send one message first. /improve works inside a conversation, and your sentence stays in the box.' });
    const root = projectRootPath;
    const name = root.split('/').filter(Boolean).pop() ?? root;
    const providerInfo = improveProviderInfo();
    const requestId = ++improveRequests.current;
    const blank = (text: string, reason: string): ImproveCardProposal => ({ sentence: text, settings: { command: '', rule: { kind: 'line', pattern: '' }, direction: 'lower' }, reason });
    const open = (card: ImproveCardProposal, pending: boolean) => setImproveCard({ card, root, name, sessionId: chat, provider: providerInfo, requestId, pending, ...(madeChat ? { createdChat: true } : {}) });
    box.empty();
    if (!sentence) return open(blank('', 'Say which number to improve, or fill in the card.'), false);
    open(blank(sentence, 'Working out the measure...'), true);
    void proposeImproveCard(sentence, providerInfo, root).then(({ card, unreachable, refused }) => {
      // A card closed, or replaced by a newer /improve, takes no answer.
      setImproveCard((current) => {
        if (!current || current.requestId !== requestId) return current;
        const next = card ?? blank(sentence, refused ? refused : unreachable ? 'The model cannot be reached, so no card was made. Fill in the card, or send the sentence as a message.' : 'No number to improve was found in that sentence. Fill in the card, or send the sentence as a message.');
        return { ...current, card: next, pending: false };
      });
    });
  };

  /** Closes the card and puts its sentence back in the box, unless the box has something typed. */
  const closeImproveCard = () => {
    const sentence = improveCard?.card.sentence ?? '';
    // A conversation this card made, closed before anything was started, is not left behind in the sidebar.
    if (improveCard?.createdChat) dropConversation?.(improveCard.sessionId);
    setImproveCard(null);
    if (sentence) box.restore(sentence);
  };

  /** Removes the card without giving the sentence back: it was started, or sent as an ordinary message. */
  const dropImproveCard = () => setImproveCard(null);
  const bumpImproveTick = () => setImproveTick((tick) => tick + 1);

  return { improveCard, improveTick, improveProviderInfo, runImproveCommand, closeImproveCard, dropImproveCard, bumpImproveTick };
}
