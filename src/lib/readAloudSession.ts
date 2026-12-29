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

type ReadAloudStorage = Pick<Storage,"getItem"|"setItem"|"removeItem">;
export type ReadAloudSnapshot = { active: ReadAloudSession | null; shelf: ReadAloudShelf | null; readable: boolean };
export type ShelfMutation =
  | { kind: "save"; session: ReadAloudSession; label: string }
  | { kind: "remove"; passageKey: string }
  | { kind: "resume"; passageKey: string; expected: ReadAloudSession | null; expectedSaved: boolean }
  | { kind: "new"; expected: ReadAloudSession; expectedSaved: boolean }
  | { kind: "generated"; session: ReadAloudSession }
  | { kind: "repeat"; passageKey: string }
  | { kind: "understood"; passageKey: string }
  | { kind: "target"; passageKey: string; target: number };
export type ShelfMutationStatus="ok"|"changed"|"full"|"missing"|"storage-error";
export type ShelfMutationResult={status:ShelfMutationStatus;snapshot:ReadAloudSnapshot};

export const readAloudMutationLock = (userId:string) => readAloudShelfKey(userId)+":mutation";
export function readAloudSnapshot(storage:ReadAloudStorage,userId:string):ReadAloudSnapshot {
  try {
    return { active:parseReadAloudSession(storage.getItem(readAloudKey(userId))),
      shelf:parseReadAloudShelf(storage.getItem(readAloudShelfKey(userId))), readable:true };
  } catch { return {active:null,shelf:null,readable:false}; }
}

const sameSession=(a:ReadAloudSession|null,b:ReadAloudSession|null)=>JSON.stringify(a)===JSON.stringify(b);
// Recovery if a prior write only reached one of the two keys: keep completed
// reads, understood state and the larger target. A subsequent explicit target
// change applies to that latest count and may lower the target if valid.
export function mergeReadAloudProgress(active:ReadAloudSession,saved:ReadAloudSession):ReadAloudSession {
  if(readAloudPassageKey(active)!==readAloudPassageKey(saved))return active;
  const completed=Math.max(active.completed,saved.completed);
  return {...active,completed,understood:active.understood||saved.understood,target:Math.max(active.target,saved.target,completed)};
}

// Each mutation reads fresh storage (never a tab's cached shelf). The caller
// serializes cross-tab mutations with an account-specific Web Lock where available.
// Progress intents apply to the latest same-passage count, not the older UI
// snapshot, so each completed-reading tap advances exactly once up to the target.
export function mutateReadAloudStorage(storage:ReadAloudStorage,userId:string,mutation:ShelfMutation,now:number):ShelfMutationResult {
  const snapshot=readAloudSnapshot(storage,userId);
  const result=(status:ShelfMutationStatus):ShelfMutationResult=>({status,snapshot});
  if(!snapshot.readable)return result("storage-error");
  const {active,shelf}=snapshot;
  let nextActive=active,nextShelf=shelf;
  const matching=(passageKey:string)=>shelf?.entries.find(entry=>readAloudPassageKey(entry.session)===passageKey);
  const matchesActive=(passageKey:string)=>!!active&&readAloudPassageKey(active)===passageKey;
  function safelyReplace(expected:ReadAloudSession|null,expectedSaved:boolean):boolean {
    if(!sameSession(active,expected))return false;
    if(expected&&expectedSaved&&!sameSession(matching(readAloudPassageKey(expected))?.session??null,expected))return false;
    return true;
  }
  switch(mutation.kind){
    case "save": {
      if(!shelf)return result("storage-error");
      // This is the explicit passage the user tapped Save on, even if another
      // tab switched the account's active draft before this lock was acquired.
      const requested=parseReadAloudSession(JSON.stringify(mutation.session));
      if(!requested)return result("changed");
      const passageKey=readAloudPassageKey(requested);
      const existing=matching(passageKey);
      const isActive=!!active&&matchesActive(passageKey);
      const source=isActive&&active?active:requested;
      const merged=existing?mergeReadAloudProgress(source,existing.session):source;
      // A stale explicit save cannot undo a more recent target choice.
      const saved=existing&&!isActive?{...merged,target:Math.max(existing.session.target,merged.completed)}:merged;
      if(isActive)nextActive=saved;
      nextShelf=saveReadAloudPassage(shelf,saved,mutation.label,now);
      if(!nextShelf)return result("full");
      break;
    }
    case "remove":
      if(!shelf)return result("storage-error");
      if(!matching(mutation.passageKey))return result("missing");
      nextShelf=removeReadAloudPassage(shelf,mutation.passageKey);
      break;
    case "resume": {
      if(!safelyReplace(mutation.expected,mutation.expectedSaved))return result("changed");
      if(!shelf)return result("storage-error");
      const entry=matching(mutation.passageKey);
      if(!entry)return result("missing");
      nextActive=active&&matchesActive(mutation.passageKey)?mergeReadAloudProgress(active,entry.session):entry.session;
      nextShelf=saveReadAloudPassage(shelf,nextActive,"",now);
      break;
    }
    case "new":
      if(!safelyReplace(mutation.expected,mutation.expectedSaved))return result("changed");
      nextActive=null;
      break;
    case "generated":
      if(active)return result("changed");
      nextActive=mutation.session;
      break;
    case "repeat":
    case "understood":
    case "target": {
      if(!active||!matchesActive(mutation.passageKey))return result("changed");
      const entry=matching(mutation.passageKey);
      const latest=entry?mergeReadAloudProgress(active,entry.session):active;
      if(mutation.kind==="repeat")nextActive=completeReadAloud(latest);
      else if(mutation.kind==="understood")nextActive={...latest,understood:true};
      else {
        if(!validTarget(mutation.target)||mutation.target<latest.completed)return result("changed");
        nextActive=setReadAloudTarget(latest,mutation.target);
      }
      // Never resurrect a passage another tab explicitly removed.
      if(entry&&shelf)nextShelf=saveReadAloudPassage(shelf,nextActive,"",now);
      break;
    }
  }
  try {
    // Shelf first: if an active-key write fails after this, the next same-passage
    // intent can recover the retained shelf count. No false success is reported.
    if(nextShelf&&nextShelf!==shelf)storage.setItem(readAloudShelfKey(userId),JSON.stringify(nextShelf));
    if(!sameSession(active,nextActive)){
      if(nextActive)storage.setItem(readAloudKey(userId),JSON.stringify(nextActive));
      else storage.removeItem(readAloudKey(userId));
    }
    return {status:"ok",snapshot:{active:nextActive,shelf:nextShelf,readable:true}};
  } catch {
    return {status:"storage-error",snapshot:readAloudSnapshot(storage,userId)};
  }
}
