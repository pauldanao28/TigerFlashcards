import { emptySyncState, parseSyncState, replaySyncIntents, type PendingIntent, type SyncState } from "./readAloudSyncState";

export type SyncRow={revision:number;state:SyncState};
export type SyncTransport={
  read:()=>Promise<unknown|null>;
  insert:(state:SyncState)=>Promise<number|null>;
  update:(revision:number,state:SyncState)=>Promise<number|null>;
};
export type FlushResult={row:SyncRow|null;accepted:number;conflict:string|null};
export async function parseSyncRow(raw:unknown):Promise<SyncRow|null>{
  if(!raw||typeof raw!=="object")return null;
  const {revision,schema_version,state}=raw as Record<string,unknown>;
  if(schema_version!==1||typeof revision!=="number"||!Number.isSafeInteger(revision)||revision<1)return null;
  const parsed=await parseSyncState(state);
  return parsed?{revision,state:parsed}:null;
}
async function readRow(api:SyncTransport){
  const raw=await api.read();
  if(raw===null)return null;
  const row=await parseSyncRow(raw);
  if(!row)throw Error("Malformed cloud Read Aloud data; do not overwrite");
  return row;
}
// API returns null only on CAS conflict or duplicate insert. Network/auth
// errors throw; caller retains all pending intents and invalidates cached row.
export async function flushReadAloudIntents(api:SyncTransport,initial:SyncRow|null|undefined,queue:PendingIntent[],isCurrent:()=>boolean):Promise<FlushResult>{
  function guard(){if(!isCurrent())throw new DOMException("Account changed","AbortError");}
  guard();
  if(!queue.length)return {row:initial??null,accepted:0,conflict:null};
  let row=initial===undefined?await readRow(api):initial;
  for(let attempt=0;attempt<3;attempt++){
    guard();
    const before=row?.state??emptySyncState();
    const replay=replaySyncIntents(before,queue,row?.revision??null);
    // Existing watermarks may acknowledge all queued work even after a lost response.
    if(replay.state===before)return {row,accepted:replay.accepted,conflict:replay.conflict};
    const validated=await parseSyncState(replay.state);
    guard();
    if(!validated)throw Error("Invalid local Read Aloud data; retain queue");
    const expected=(row?.revision??0)+1;
    if(!Number.isSafeInteger(expected))throw Error("Read Aloud revision overflow");
    const result=row?await api.update(row.revision,validated):await api.insert(validated);
    guard();
    if(result===expected)return {row:{revision:expected,state:validated},accepted:replay.accepted,conflict:replay.conflict};
    if(result!==null)throw Error("Unexpected Read Aloud write response");
    if(attempt<2){row=await readRow(api);guard();}
  }
  return {row:null,accepted:0,conflict:"Concurrent changes; retry or review"};
}
