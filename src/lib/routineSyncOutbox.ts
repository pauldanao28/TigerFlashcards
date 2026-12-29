import {blankDay,blankSettings, type DayRecord, type SettingsRecord} from "./routineSyncModel";
const DB="flashkado-routine-sync-v1";
let opened:Promise<IDBDatabase>|null=null;
function db():Promise<IDBDatabase>{
  if(opened)return opened;
  opened=new Promise((resolve,reject)=>{
    const req=indexedDB.open(DB,1);
    req.onupgradeneeded=()=>{const store=req.result.createObjectStore("days",{keyPath:["account","day"]});store.createIndex("account","account");req.result.createObjectStore("settings",{keyPath:"account"});};
    req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();opened=null;};resolve(req.result);};
    req.onerror=()=>reject(req.error??Error("Routine journal unavailable"));
    req.onblocked=()=>reject(Error("Routine journal blocked"));
  }).catch(error=>{opened=null;throw error;}) as Promise<IDBDatabase>;
  return opened;
}
async function mutate<T>(storeName:"days"|"settings",key:IDBValidKey,initial:()=>T,fn:(current:T)=>T):Promise<T>{
  const instance=await db();
  return new Promise((resolve,reject)=>{
    const tx=instance.transaction(storeName,"readwrite"),store=tx.objectStore(storeName),req=store.get(key);
    let result:T;let cause:unknown;
    req.onsuccess=()=>{try{const current=(req.result as T|undefined)??initial();result=fn(current);if(!req.result||result!==current)store.put(result);}catch(error){cause=error;tx.abort();}};
    tx.oncomplete=()=>resolve(result);
    tx.onerror=()=>reject(cause??tx.error??Error("Routine journal write failed"));
    tx.onabort=()=>reject(cause??tx.error??Error("Routine journal write aborted"));
  });
}
export function mutateRoutineDay(account:string,day:string,fn:(current:DayRecord)=>DayRecord){return mutate("days",[account,day],()=>blankDay(account,day),fn);}
export function mutateRoutineSettings(account:string,fn:(current:SettingsRecord)=>SettingsRecord){return mutate("settings",account,()=>blankSettings(account),fn);}
export async function readRoutineDays(account:string):Promise<DayRecord[]>{
  const instance=await db();
  return new Promise((resolve,reject)=>{
    const tx=instance.transaction("days","readonly"),req=tx.objectStore("days").index("account").getAll(account);
    req.onsuccess=()=>resolve(req.result as DayRecord[]);req.onerror=()=>reject(req.error??Error("Routine journal read failed"));
  });
}
