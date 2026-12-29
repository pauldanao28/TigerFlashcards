import type {RescueRound} from "./weakRescueProgress";
const keyPrefix=(account:string)=>"flashkado_rescue_round_v1:"+encodeURIComponent(account)+":";
const canonical=(r:RescueRound)=>JSON.stringify({round_id:r.round_id,study_date:r.study_date,completed_card_ids:r.completed_card_ids,wrong_pairs:r.wrong_pairs.map(p=>({card_id:p.card_id,choice:p.choice}))});
export function createWeakRescueOutbox(storage:Storage,account:string){
 const prefix=keyPrefix(account);
 const key=(id:string)=>prefix+id;
 function parse(raw:string|null):RescueRound|null{
  try{if(!raw)return null;const row=JSON.parse(raw) as RescueRound;
    if(typeof row.round_id!=="string"||typeof row.study_date!=="string"||!Array.isArray(row.completed_card_ids)||!Array.isArray(row.wrong_pairs))return null;
    return row;
  }catch{return null;}
 }
 return {
  save(row:RescueRound){
    const previous=parse(storage.getItem(key(row.round_id)));
    if(previous&&canonical(previous)!==canonical(row))throw Error("Rescue round identity conflict");
    storage.setItem(key(row.round_id),canonical(row)); // one key per round; never overwrite another tab's journal
  },
  list(){
    const rows:RescueRound[]=[];
    for(let i=0;i<storage.length;i++){
      const k=storage.key(i);if(!k?.startsWith(prefix))continue;
      const row=parse(storage.getItem(k));if(row&&key(row.round_id)===k)rows.push(row);
    }
    return rows.sort((a,b)=>a.study_date.localeCompare(b.study_date)||a.round_id.localeCompare(b.round_id));
  },
  acknowledge(row:RescueRound){
    const previous=parse(storage.getItem(key(row.round_id)));
    if(previous&&canonical(previous)===canonical(row))storage.removeItem(key(row.round_id));
  },
 };
}
type Local=ReturnType<typeof createWeakRescueOutbox>;
export type RescueRoundTransport={writeAndRead(rows:RescueRound[]):Promise<RescueRound[]>};
export function createWeakRescueFlush(local:Local,transport:RescueRoundTransport,isCurrent:()=>boolean,online:()=>boolean){
 let flight:Promise<number>|null=null;
 const flush=()=>{
  if(flight)return flight;
  flight=(async()=>{
    if(!isCurrent()||!online())return 0;
    const rows=local.list().slice(0,10);if(!rows.length)return 0;
    const remote=await transport.writeAndRead(rows);
    if(!isCurrent())return 0;
    let ack=0;
    for(const row of rows){
      if(remote.some(r=>canonical(r)===canonical(row))){local.acknowledge(row);ack++;}
    }
    return ack;
  })().finally(()=>{flight=null;});
  return flight;
 };
 return flush;
}
