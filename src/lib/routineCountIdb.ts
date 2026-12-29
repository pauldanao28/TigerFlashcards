import {countReceipt, countReceiptKey, type CountReceipt} from "./routineCountModel";
type Stored={account:string;identity:string;receipt:CountReceipt;pending:0|1;observed_day:string};
const DB="flashkado-routine-count-v2";
let opened:Promise<IDBDatabase>|null=null;
const request=<T>(req:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error??Error("Count storage failed"))});
function database(){
 if(opened)return opened;
 const flight=new Promise<IDBDatabase>((resolve,reject)=>{
  const req=indexedDB.open(DB,1);
  req.onupgradeneeded=()=>{const s=req.result.createObjectStore("receipts",{keyPath:["account","identity"]});s.createIndex("pending",["account","pending"]);s.createIndex("day",["account","receipt.study_date"]);};
  req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();opened=null};resolve(db)};
  req.onerror=()=>reject(req.error??Error("Count storage unavailable"));req.onblocked=()=>reject(Error("Count storage blocked"));
 });opened=flight;void flight.catch(()=>{if(opened===flight)opened=null});return flight;
}
async function tx<T>(mode:IDBTransactionMode,run:(s:IDBObjectStore)=>Promise<T>){
 const db=await database(), transaction=db.transaction("receipts",mode),s=transaction.objectStore("receipts");
 const done=new Promise<void>((resolve,reject)=>{transaction.oncomplete=()=>resolve();transaction.onabort=()=>reject(transaction.error??Error("Count transaction aborted"));transaction.onerror=()=>reject(transaction.error??Error("Count transaction failed"))});
 try{const result=await run(s);await done;return result}catch(e){try{transaction.abort()}catch{}await done.catch(()=>{});throw e;}
}
export function countIdb(account:string){
 if(!account)throw Error("Account required");
 const identity=(r:CountReceipt)=>[account,countReceiptKey(r)];
 const pendingRange=()=>IDBKeyRange.only([account,1]);
 return {
  record(input:CountReceipt){const receipt=countReceipt(input.source,input.unit_id,input.study_date);return tx("readwrite",async s=>{
   const previous=await request(s.get(identity(receipt))) as Stored|undefined;
   if(previous)return false;
   if(await request(s.index("pending").count(pendingRange()))>=2048)throw Error("Count outbox full; reconnect to sync");
   await request(s.add({account,identity:countReceiptKey(receipt),receipt,pending:1,observed_day:receipt.study_date} satisfies Stored));return true;
  });},
  pending(limit=50){return tx("readonly",async s=>(await request(s.index("pending").getAll(pendingRange(),Math.max(1,Math.min(2048,limit)))) as Stored[]).map(r=>r.receipt));},
  day(day:string){return tx("readonly",async s=>(await request(s.index("day").getAll(IDBKeyRange.only([account,day]))) as Stored[]).map(r=>({receipt:r.receipt,pending:!!r.pending})));},
  acknowledge(expected:CountReceipt,canonical:CountReceipt,isCurrent:()=>boolean=()=>true){
   const receipt=countReceipt(canonical.source,canonical.unit_id,canonical.study_date);
   if(countReceiptKey(expected)!==countReceiptKey(receipt))return Promise.resolve(false);
   return tx("readwrite",async s=>{
    const previous=await request(s.get(identity(expected))) as Stored|undefined;
    if(!isCurrent()||!previous||previous.receipt.study_date!==expected.study_date||!previous.pending)return false;
    // Server canonical day is authoritative for a cross-device replay. Preserve
    // observed_day for diagnosis but never count the duplicate on its new day.
    await request(s.put({...previous,receipt,pending:0} satisfies Stored));return true;
   });
  }
 };
}
