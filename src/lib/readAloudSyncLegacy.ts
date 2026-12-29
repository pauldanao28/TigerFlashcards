import {readAloudKey,readAloudShelfKey,parseReadAloudSession,parseReadAloudShelf,type ReadAloudSession,type ReadAloudSnapshot} from "./readAloudSession";
import {emptySyncState,passageId,parseSyncState,type Practice,type SyncState} from "./readAloudSyncState";
export type LegacyBackup={activeRaw:string|null;shelfRaw:string|null};
export function readLegacyBackup(storage:Pick<Storage,"getItem">,userId:string):LegacyBackup{
  return {activeRaw:storage.getItem(readAloudKey(userId)),shelfRaw:storage.getItem(readAloudShelfKey(userId))};
}
export async function legacyToSyncState(backup:LegacyBackup):Promise<SyncState>{
  const active=parseReadAloudSession(backup.activeRaw),shelf=parseReadAloudShelf(backup.shelfRaw);
  if((backup.activeRaw!==null&&!active)||!shelf)throw Error("Legacy saved passages unreadable; backup retained");
  const state=emptySyncState();
  async function add(session:ReadAloudSession,label:string){
    const id=await passageId(session.passage),{version:_,...fields}=session;
    const existing=state.passages[id],completed=Math.max(existing?.completed??0,fields.completed);
    const practice:Practice={...fields,completed,target:Math.max(fields.target,existing?.target??0,completed),understood:fields.understood||!!existing?.understood,epoch:existing?.epoch??crypto.randomUUID(),label:(existing?.label??label.trim())||session.passage.text.slice(0,48)};
    state.passages[id]=practice;return id;
  }
  for(const entry of shelf.entries)state.shelf.push(await add(entry.session,entry.label));
  if(active)state.active=await add(active,"");
  const valid=await parseSyncState(state);
  if(!valid)throw Error("Legacy saved passages cannot fit sync format; backup retained");
  return valid;
}
export function practiceSession(p:Practice):ReadAloudSession{
  const {epoch:_,label:__,...fields}=p;return {version:1,...fields};
}
export function syncSnapshot(s:SyncState):ReadAloudSnapshot{
  return {active:s.active?practiceSession(s.passages[s.active]):null,shelf:{version:1,entries:s.shelf.map(id=>({session:practiceSession(s.passages[id]),label:s.passages[id].label,lastPracticed:0}))},readable:true};
}
