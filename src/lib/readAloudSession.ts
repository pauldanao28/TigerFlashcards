export type ReadAloudPassage = {
  text: string;
  meaning: string;
  vocabulary: { word: string; reading: string; meaning: string }[];
  questions: { question: string; answer: string }[];
};
export type ReadAloudSession = {
  version: 1;
  level: string;
  minutes: number;
  target: number;
  completed: number;
  understood: boolean;
  passage: ReadAloudPassage;
};

export const READ_LEVELS = ["N5", "N4", "N3", "N2", "N1"] as const;
export const validMinutes = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
export const validTarget = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 10;
export const readAloudKey = (userId: string) => "flashkado:read-aloud:v1:" + encodeURIComponent(userId);

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim();
export function parseReadAloudPassage(value: unknown): ReadAloudPassage | null {
  if (!isObject(value) || !nonempty(value.text) || !nonempty(value.meaning)) return null;
  if (!Array.isArray(value.vocabulary) || !value.vocabulary.length ||
      !value.vocabulary.every(v => isObject(v) && nonempty(v.word) && nonempty(v.reading) && nonempty(v.meaning))) return null;
  if (!Array.isArray(value.questions) || !value.questions.length ||
      !value.questions.every(q => isObject(q) && nonempty(q.question) && nonempty(q.answer))) return null;
  return {
    text: value.text.trim(), meaning: value.meaning.trim(),
    vocabulary: value.vocabulary.map(v => ({ word: v.word, reading: v.reading, meaning: v.meaning })),
    questions: value.questions.map(q => ({ question: q.question, answer: q.answer })),
  };
}
export function parseReadAloudSession(raw: string | null): ReadAloudSession | null {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!isObject(value) || value.version !== 1 ||
      typeof value.level !== "string" || !READ_LEVELS.some(level => level === value.level) ||
      !validMinutes(value.minutes) || !validTarget(value.target) ||
      typeof value.completed !== "number" || !Number.isInteger(value.completed) ||
      value.completed < 0 || value.completed > value.target ||
      typeof value.understood !== "boolean" || (!value.understood && value.completed !== 0)) return null;
    const passage = parseReadAloudPassage(value.passage);
    return passage ? { version: 1, level: value.level, minutes: value.minutes, target: value.target,
      completed: value.completed, understood: value.understood, passage } : null;
  } catch { return null; }
}
export function completeReadAloud(session: ReadAloudSession): ReadAloudSession {
  return !session.understood || session.completed >= session.target
    ? session : { ...session, completed: session.completed + 1 };
}
export function setReadAloudTarget(session: ReadAloudSession, target: number): ReadAloudSession {
  return validTarget(target) && target >= session.completed ? { ...session, target } : session;
}

export const READ_ALOUD_SHELF_CAP = 5;
export const readAloudShelfKey = (userId: string) => "flashkado:read-aloud-shelf:v1:" + encodeURIComponent(userId);
export type SavedReadAloud = { session: ReadAloudSession; label: string; lastPracticed: number };
export type ReadAloudShelf = { version: 1; entries: SavedReadAloud[] };

// Exact passage content identifies a saved exercise, independently of its counter.
export const readAloudPassageKey = (session: ReadAloudSession) =>
  JSON.stringify(session.passage);
export const emptyReadAloudShelf = (): ReadAloudShelf => ({ version: 1, entries: [] });
export function parseReadAloudShelf(raw: string | null): ReadAloudShelf | null {
  if (raw === null) return emptyReadAloudShelf();
  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value) || value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > READ_ALOUD_SHELF_CAP) return null;
    const entries: SavedReadAloud[] = [];
    const seen = new Set<string>();
    for (const entry of value.entries) {
      if (!isObject(entry) || !nonempty(entry.label) || typeof entry.lastPracticed !== "number" ||
          !Number.isFinite(entry.lastPracticed) || entry.lastPracticed < 0) return null;
      const session = parseReadAloudSession(JSON.stringify(entry.session));
      if (!session) return null;
      const key = readAloudPassageKey(session);
      if (seen.has(key)) return null;
      seen.add(key);
      entries.push({ session, label: entry.label, lastPracticed: entry.lastPracticed });
    }
    return { version: 1, entries };
  } catch { return null; }
}
export function saveReadAloudPassage(shelf: ReadAloudShelf, session: ReadAloudSession, label: string, lastPracticed: number): ReadAloudShelf | null {
  const key = readAloudPassageKey(session);
  const existing = shelf.entries.find(entry => readAloudPassageKey(entry.session) === key);
  if (!existing && shelf.entries.length >= READ_ALOUD_SHELF_CAP) return null;
  const fallback = session.passage.text.split("\n")[0].slice(0, 48);
  return { version: 1, entries: [{ session, label: existing?.label ?? (label.trim() || fallback), lastPracticed },
    ...shelf.entries.filter(entry => readAloudPassageKey(entry.session) !== key)] };
}
export function removeReadAloudPassage(shelf: ReadAloudShelf, key: string): ReadAloudShelf {
  return { version: 1, entries: shelf.entries.filter(entry => readAloudPassageKey(entry.session) !== key) };
}
