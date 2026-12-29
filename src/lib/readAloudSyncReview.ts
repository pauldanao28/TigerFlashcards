import {applyIntent,observe,legacyOverlapIds,observedLegacyChoice,type LegacyOverlapChoice,type SyncIntent,type SyncState,type PendingIntent,type Practice} from "./readAloudSyncState";
export function reviewAction(state:SyncState,op:PendingIntent,removeIds:string[],prefer:"local"|"cloud",choices:Record<string,"local"|"cloud">={},revision:number|null=null):SyncIntent|null{
  const original=op.intent.kind==="review"?op.intent.action:op.intent;
  let preview=state;
  const removals=removeIds.map(id=>{const observed=observe(preview,id);return observed?{kind:"remove" as const,observed,tombstone:crypto.randomUUID(),nextEpoch:crypto.randomUUID()}:null;});
  if(removals.some(x=>!x))return null;
  const exact=removals.filter((x):x is NonNullable<typeof x>=>!!x);
  for(const removal of exact){const r=applyIntent(preview,removal,revision);if(r.conflict)return null;preview=r.state;}
  let action:Exclude<SyncIntent,{kind:"review"}>;
  switch(original.kind){
    case "new":action={...original,expected:observe(preview)};break;
    case "import":{
      const overlaps:Record<string,LegacyOverlapChoice>={};
      for(const id of legacyOverlapIds(preview,original.state)){
        const selected=choices[id];
        if(selected!=="local"&&selected!=="cloud")return null;
        const choice=observedLegacyChoice(preview,id,selected);if(!choice)return null;overlaps[id]=choice;
      }
      action={...original,resolution:{expected:observe(preview),active:prefer,reviewedRevision:revision,overlaps}};break;
    }
    case "save": {
      const p=preview.passages[original.id]??original.practice;
      if(!p)return null;
      action={...original,epoch:p.epoch,practice:p,observedTombstone:preview.tombstones[original.id]??null};break;
    }
    case "target":{const p=preview.passages[original.id];if(!p||p.epoch!==original.epoch||original.target<p.completed)return null;action=original;break;}
    case "switch":{const p=preview.passages[original.id];if(!p||!preview.shelf.includes(original.id))return null;action={...original,epoch:p.epoch,expected:observe(preview)};break;}
    case "stop":{const observed=observe(preview);if(!observed||observed.id!==original.expected.id)return null;action={kind:"stop",expected:observed};break;}
    case "remove":{const observed=observe(preview,original.observed.id);if(!observed||!observed.saved)return null;action={...original,observed,tombstone:crypto.randomUUID(),nextEpoch:crypto.randomUUID()};break;}
    default:return null; // Never retarget an old-epoch repeat or restart automatically.
  }
  const result:SyncIntent=exact.length?{kind:"review",removals:exact,action}:action;
  return applyIntent(state,result,revision).conflict?null:result;
}
export function conflictPassage(op:PendingIntent):Practice|null{
  const i=op.intent.kind==="review"?op.intent.action:op.intent;
  return i.kind==="new"?i.practice:i.kind==="save"?i.practice??null:i.kind==="import"&&i.state.active?i.state.passages[i.state.active]:null;
}
