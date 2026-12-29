import {type CountReceipt} from "./routineCountModel";
// Transfer across two existing IndexedDB databases without an unsafe gap:
// the accepted intent+receipt were atomic in Read Aloud; commit each receipt
// into the destination before deleting the exact source copy. Replaying after
// a crash is harmless because the destination has an immutable unique key.
export type RoutineBridge={
 read:()=>Promise<CountReceipt[]>;
 record:(receipt:CountReceipt)=>Promise<boolean>;
 remove:(receipts:readonly CountReceipt[])=>Promise<void>;
 isCurrent:()=>boolean;
};
export async function transferReadAloudRoutineReceipts(bridge:RoutineBridge){
 if(!bridge.isCurrent())return 0;
 const rows=await bridge.read(),transferred:CountReceipt[]=[];
 let failure:unknown;
 for(const row of rows){
  if(!bridge.isCurrent())break;
  try{
   // false from CountIdb means the same identity already exists durably.
   await bridge.record(row);
   transferred.push(row);
  }catch(error){failure=error;break;}
 }
 // Do not touch an old account after an auth/account generation changes.
 if(transferred.length&&bridge.isCurrent())await bridge.remove(transferred);
 if(failure!==undefined)throw failure;
 return transferred.length;
}
