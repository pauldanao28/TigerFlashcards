import type { FlashcardData } from "./types";

// Read-only projection from the already-loaded, account-scoped Study deck.
export function getRecentlyReviewedPeek(cards: readonly FlashcardData[], cardId: string | null, historyUserId: string | undefined, currentUserId: string | undefined, deckUserId: string | undefined) {
  if (!cardId || !historyUserId || historyUserId !== currentUserId || historyUserId !== deckUserId) return null;
  const card = cards.find(item => item.id === cardId);
  if (!card) return null;
  return { japanese: card.japanese, reading: card.reading, english: card.english, partOfSpeech: card.partOfSpeech,
    exampleSentence: card.exampleSentence?.jp?.trim() ? { ...card.exampleSentence } : null };
}
