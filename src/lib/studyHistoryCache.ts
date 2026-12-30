// Read-side cache for last-ten Study history dots only. Never modifies grades,
// score/goal counts or either existing write outbox. Exact IDs fence overlays.
export const STUDY_HISTORY_TTL_MS = 60_000;
export const STUDY_HISTORY_MAX_KEYS = 120;
export type HistoryDirection = "jp_to_en" | "en_to_jp";
export type HistoryScope = { account: string; cardId: string; direction: HistoryDirection };
type Event = { key: string; timestamp: string; passed: boolean; serverId?: string };
type Display = { results: boolean[]; fresh: boolean; pending: boolean; freshUntil: number | null };
type Entry = { scope: HistoryScope; remote?: Event[]; locals: Event[]; legacy?: boolean[]; checkedAt: number | null; flight?: Promise<Display | null>; controller?: AbortController; revision: number };
const keyFor = (s: HistoryScope) => JSON.stringify([s.account, s.cardId, s.direction]);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const direction = (v: unknown): v is HistoryDirection => v === "jp_to_en" || v === "en_to_jp";
const stamp = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const serverId = (v: unknown): string | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0) || (typeof v === "string" && /^[1-9][0-9]*$/.test(v)) ? String(v) : null;
// Preserve sub-millisecond PostgreSQL timestamp ordering without rounding ties
// to the browser's millisecond Date precision.
function fraction(v: string) { return Number((v.match(/\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/i)?.[1] ?? "").padEnd(9, "0").slice(3, 9)); }
function compare(a: Event, b: Event) {
  const time = Date.parse(a.timestamp) - Date.parse(b.timestamp) || fraction(a.timestamp) - fraction(b.timestamp);
  if (time) return time;
  if (a.serverId && b.serverId) return a.serverId.length - b.serverId.length || a.serverId.localeCompare(b.serverId);
  if (!!a.serverId !== !!b.serverId) return a.serverId ? -1 : 1;
  return a.key.localeCompare(b.key);
}
function newest(events: Event[]) {
  return [...events].sort(compare).slice(-10);
}
function merge(e: Entry): Event[] {
  const byId = new Map(e.locals.map(v => [v.key, v]));
  for (const v of e.remote ?? []) byId.set(v.key, v); // authoritative persisted identity wins
  return newest([...byId.values()]);
}
function display(e: Entry, at: number): Display | null {
  const events = merge(e), pending = e.locals.length > 0;
  // Exact identities alone are not verified freshness. A persisted/stale
  // view, failed refresh, or unresolved local overlay is only known history.
  const fresh = e.remote !== undefined && !pending && e.checkedAt !== null &&
    at >= e.checkedAt && at-e.checkedAt < STUDY_HISTORY_TTL_MS;
  const status = { fresh, pending, freshUntil: fresh ? e.checkedAt! + STUDY_HISTORY_TTL_MS : null };
  if (e.remote !== undefined || events.length) return { results: events.map(v => v.passed), ...status };
  return e.legacy ? { results: e.legacy, ...status } : null;
}
function parseRemote(rows: unknown): Event[] {
  if (!Array.isArray(rows) || rows.length > 10) throw Error("Recent review history unavailable");
  const seen = new Set<string>(), result: Event[] = [];
  for (const row of rows) {
    const id = serverId(row?.id);
    if (!id || !stamp(row?.reviewed_at) || typeof row?.passed !== "boolean" || (row.client_event_id != null && !uuid(row.client_event_id))) throw Error("Invalid recent review row");
    const key = row.client_event_id ? "event:" + row.client_event_id.toLowerCase() : "row:" + id;
    if (seen.has(key)) throw Error("Duplicate recent review identity");
    seen.add(key); result.push({ key, timestamp: row.reviewed_at, passed: row.passed, serverId: id });
  }
  return newest(result);
}
function parseStored(v: unknown): Event | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Event;
  if (!stamp(e.timestamp) || typeof e.passed !== "boolean" || typeof e.key !== "string") return null;
  if (e.key.startsWith("event:") && uuid(e.key.slice(6)) && (e.serverId === undefined || serverId(e.serverId))) return { ...e, serverId: e.serverId === undefined ? undefined : serverId(e.serverId)! };
  if (e.key.startsWith("row:") && serverId(e.serverId) === e.key.slice(4)) return { ...e, serverId: serverId(e.serverId)! };
  return null;
}
type Store = Pick<Storage, "getItem" | "setItem">;
export function createStudyHistoryCache(getStorage: () => Store | undefined = () => undefined, now = Date.now, maxKeys = STUDY_HISTORY_MAX_KEYS) {
  let account: string | null = null, generation = 0;
  const entries = new Map<string, Entry>();
  const persistedKey = (a: string) => "study_recent_history_v2_" + a;
  function abortFlights() {
    for (const e of entries.values()) { e.controller?.abort(); e.controller = undefined; e.flight = undefined; e.checkedAt = null; }
  }
  function reset(next: string | null) {
    ++generation; abortFlights(); entries.clear(); account = next;
    if (!next) return;
    // Disk is display-only at mount/re-auth: do not trust persisted freshness.
    try {
      const raw = getStorage()?.getItem(persistedKey(next));
      const saved: unknown = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(saved)) return;
      for (const item of saved.slice(-maxKeys)) {
        if (item?.scope?.account !== next || typeof item.scope.cardId !== "string" || !direction(item.scope.direction) ||
            !Array.isArray(item.locals) || (item.remote !== undefined && !Array.isArray(item.remote))) continue;
        const locals = item.locals.map(parseStored), remote = item.remote?.map(parseStored);
        if (locals.some((v: Event | null) => !v) || remote?.some((v: Event | null) => !v)) continue;
        const scope = { account: next, cardId: item.scope.cardId, direction: item.scope.direction };
        entries.set(keyFor(scope), { scope, remote: remote?.slice(-10), locals: locals.slice(-10), checkedAt: null, revision: 0 });
      }
    } catch { /* old cache is optional, not evidence of zero */ }
  }
  function activate(next: string | null) { if (account !== next) reset(next); }
  function persist() {
    if (!account) return;
    try {
      getStorage()?.setItem(persistedKey(account), JSON.stringify([...entries.values()].map(e => ({ scope: e.scope, remote: e.remote, locals: e.locals }))));
    } catch { /* presentation cache only; never modify write queues */ }
  }
  function get(scope: HistoryScope, legacy?: boolean[]): Entry | null {
    if (scope.account !== account || !scope.cardId) return null;
    const key = keyFor(scope); let e = entries.get(key);
    if (e) entries.delete(key);
    else e = { scope: { ...scope }, locals: [], checkedAt: null, revision: 0 };
    if (!e.legacy && legacy && legacy.length <= 10 && legacy.every(v => typeof v === "boolean")) e.legacy = [...legacy];
    entries.set(key, e);
    while (entries.size > Math.max(1, maxKeys)) {
      const oldest = entries.keys().next().value as string;
      entries.get(oldest)?.controller?.abort(); entries.delete(oldest);
    }
    return e;
  }
  // Capture exact durable queued events BEFORE the existing independent flush
  // can remove them. No fabricated boolean-only identities, no queue writes.
  function observeQueued(owner: string, queue: readonly unknown[]) {
    if (owner !== account) return;
    const grouped = new Map<string, { scope: HistoryScope; events: Event[] }>();
    for (const item of queue) {
      if (!item || typeof item !== "object") continue;
      const v = item as {id?:unknown; cardId?:unknown; direction?:unknown; passed?:unknown; reviewedAt?:unknown};
      if (!uuid(v.id) || typeof v.cardId !== "string" || !direction(v.direction) || typeof v.passed !== "boolean" || !stamp(v.reviewedAt)) continue;
      const scope = { account: owner, cardId: v.cardId, direction: v.direction }, k = keyFor(scope);
      let group = grouped.get(k); if (!group) { group = { scope, events: [] }; grouped.set(k, group); }
      group.events.push({ key: "event:" + v.id.toLowerCase(), timestamp: v.reviewedAt, passed: v.passed });
    }
    let changed = false;
    for (const { scope, events } of grouped.values()) {
      const e = get(scope); if (!e) continue;
      const known = new Set([...(e.remote ?? []), ...e.locals].map(v => v.key));
      const fresh = events.filter(v => !known.has(v.key));
      if (fresh.length) { e.locals = newest([...new Map([...e.locals, ...fresh].map(v => [v.key,v])).values()]); e.revision++; changed = true; }
    }
    if (changed) persist();
  }
  function peek(scope: HistoryScope, legacy?: boolean[]) { const e = get(scope, legacy); return e ? display(e, now()) : null; }
  function read(scope: HistoryScope, load: (signal: AbortSignal) => Promise<unknown>, allowed: () => boolean, force = false): Promise<Display | null> {
    const e = get(scope); if (!e) return Promise.resolve(null);
    if (!allowed()) { e.checkedAt = null; return Promise.resolve(display(e, now())); }
    if (e.flight) return e.flight;
    const at = now();
    if (!force && e.checkedAt !== null && at >= e.checkedAt && at-e.checkedAt < STUDY_HISTORY_TTL_MS) return Promise.resolve(display(e, now()));
    const token = generation, key = keyFor(scope), revision = e.revision, controller = new AbortController();
    e.controller = controller;
    const current = () => generation === token && account === scope.account && entries.get(key) === e && e.controller === controller && !controller.signal.aborted && allowed();
    const task = (async () => {
      try {
        const remote = parseRemote(await load(controller.signal));
        if (!current()) return null;
        const remoteById = new Map(remote.map(v => [v.key,v]));
        // Check exact payload too. A contradictory UUID is not a confirmation
        // and must not erase a newly captured local grade.
        if (e.locals.some(local => {
          const saved = remoteById.get(local.key);
          return saved && (saved.passed !== local.passed || Date.parse(saved.timestamp) !== Date.parse(local.timestamp) || fraction(saved.timestamp) !== fraction(local.timestamp));
        })) throw Error("Conflicting review identity");
        // Merge the CURRENT local revision, never the overlay captured at read
        // start. A grade arriving during a read is not a reason for extra I/O.
        const changedDuringRead = e.revision !== revision;
        e.locals = e.locals.filter(v => !remoteById.has(v.key));
        e.remote = remote;
        e.checkedAt = changedDuringRead ? at : now();
        persist(); return display(e, now());
      } catch { if (!current()) return null; e.checkedAt = null; return display(e, now()); }
    })();
    e.flight = task;
    const clear = () => { if (e.flight === task) { e.flight = undefined; e.controller = undefined; } };
    void task.then(clear, clear);
    return task;
  }
  // Leaving/hiding/going offline invalidates flights and cached freshness,
  // but never deletes display or local event evidence.
  function suspend() { ++generation; abortFlights(); }
  return { activate, reset, suspend, observeQueued, peek, read, size: () => entries.size };
}
