// Display-only cache: a warm title must belong to this exact authenticated user
// and (if a cards snapshot exists) its deck. Never authorizes deck operations.
const DECK_HEADER_TTL_MS = 5 * 60 * 1000;
type DeckHeader = { userId: string; deckId: string; title: string; savedAt: number };
const key = (userId: string) => `flashkado-deck-header-${userId}`;
export function readDeckHeader(userId: string, expectedDeckId?: string | null): DeckHeader | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId)) ?? "null");
    const age = Date.now() - raw?.savedAt;
    if (!raw || raw.userId !== userId || typeof raw.deckId !== "string" || !raw.deckId ||
        (expectedDeckId && raw.deckId !== expectedDeckId) ||
        typeof raw.title !== "string" || !raw.title.trim() ||
        typeof raw.savedAt !== "number" || !Number.isFinite(age) || age < 0 || age > DECK_HEADER_TTL_MS) return null;
    return raw;
  } catch { return null; }
}
export function saveDeckHeader(userId: string, deckId: string, title: string): void {
  if (!deckId || !title.trim()) { clearDeckHeader(userId); return; }
  try { localStorage.setItem(key(userId), JSON.stringify({ userId, deckId, title, savedAt: Date.now() })); } catch {}
}
export function clearDeckHeader(userId: string): void {
  try { localStorage.removeItem(key(userId)); } catch {}
}
