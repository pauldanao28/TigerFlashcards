export type ProfileNameSnapshot = {
  userId: string;
  name: string | null;
  savedAt: number;
};

const MAX_AGE = 7 * 86400000;
const memory = new Map<string, ProfileNameSnapshot>();
const key = (userId: string) => `flashkado-profile-name-${userId}`;

export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= 120 ? name : null;
}

function validAge(savedAt: unknown): savedAt is number {
  return typeof savedAt === "number" && Number.isFinite(savedAt) &&
    savedAt > 0 && savedAt <= Date.now() && Date.now() - savedAt <= MAX_AGE;
}

function isSnapshot(value: unknown, userId: string): value is ProfileNameSnapshot {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ProfileNameSnapshot>;
  return item.userId === userId && validAge(item.savedAt) &&
    (item.name === null || normalizeDisplayName(item.name) !== null);
}

export function readProfileName(userId: string): ProfileNameSnapshot | null {
  if (!userId) return null;
  const cached = memory.get(userId);
  if (isSnapshot(cached, userId)) return cached;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key(userId));
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isSnapshot(parsed, userId)) {
        memory.set(userId, parsed);
        return parsed;
      }
    }
  } catch {}

  // Existing installed users already have a Dashboard snapshot. That cache is
  // written under the authenticated user's exact ID; read only that user's name
  // as a temporary seed, never another user's key or their broader profile data.
  try {
    const raw = window.localStorage.getItem(`flashkado-dashboard-${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: { name?: unknown } };
    const name = normalizeDisplayName(parsed.data?.name);
    if (!name || !validAge(parsed.savedAt)) return null;
    const seed = { userId, name, savedAt: parsed.savedAt };
    memory.set(userId, seed);
    return seed;
  } catch {
    return null;
  }
}

export function saveProfileName(userId: string, value: unknown): ProfileNameSnapshot {
  const snapshot = { userId, name: normalizeDisplayName(value), savedAt: Date.now() };
  if (userId) {
    memory.set(userId, snapshot);
    try { window.localStorage.setItem(key(userId), JSON.stringify(snapshot)); } catch {}
  }
  return snapshot;
}

export function profileNameFor(userId: string | null, latest: ProfileNameSnapshot | null): string | null {
  if (!userId) return null;
  if (isSnapshot(latest, userId)) return latest.name;
  return readProfileName(userId)?.name ?? null;
}

// Identity requests can resolve after logout, account switch or a successful
// rename. Only the current authenticated scope may publish a result.
export function createProfileNameScope() {
  let userId: string | null = null;
  let generation = 0;
  return {
    switchUser(next: string | null): boolean {
      if (userId === next) return false;
      userId = next;
      generation++;
      return true;
    },
    begin(id: string) {
      if (userId !== id) return null;
      return { userId: id, generation: ++generation };
    },
    accepts(ticket: { userId: string; generation: number }) {
      return userId === ticket.userId && generation === ticket.generation;
    },
    invalidateFor(id: string): boolean {
      if (userId !== id) return false;
      generation++;
      return true;
    },
  };
}
