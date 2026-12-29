export type PendingWordsTicket={userId:string;version:number;words:readonly string[];count:number};
export type PendingWordsOverlay={ticket:PendingWordsTicket;status:"pending"|"failed"};
export type PendingWordsRead={userId:string;version:number};
export const samePendingWords=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((word,i)=>word===b[i]);
// Account-scoped local authority. Only actual queue edits or explicit retries
// advance a version, not an AddWordsSheet render/observed count.
export function createPendingWordsFence(){
  type Entry={version:number;overlay?:PendingWordsOverlay};
  const entries=new Map<string,Entry>();
  const get=(userId:string)=>{let entry=entries.get(userId);if(!entry){entry={version:0};entries.set(userId,entry);}return entry;};
  return {
    overlay(userId:string){return get(userId).overlay;},
    begin(userId:string,words:readonly string[]):PendingWordsTicket{
      const entry=get(userId),existing=entry.overlay;
      if(existing?.status==="pending"&&samePendingWords(existing.ticket.words,words))return existing.ticket;
      const ticket={userId,version:++entry.version,words:[...words],count:words.length};
      entry.overlay={ticket,status:"pending"};return ticket;
    },
    settle(ticket:PendingWordsTicket,success:boolean){
      const entry=get(ticket.userId);
      if(entry.overlay?.ticket!==ticket)return false;
      // A failed write leaves the exact local list authoritative until retry.
      if(success)entry.overlay=undefined;
      else entry.overlay={ticket,status:"failed"};
      return true;
    },
    captureRead(userId:string):PendingWordsRead|null{
      const entry=get(userId);return entry.overlay?null:{userId,version:entry.version};
    },
    acceptsRead(ticket:PendingWordsRead){
      const entry=get(ticket.userId);return !entry.overlay&&entry.version===ticket.version;
    }
  };
}
export type PendingBadge={userId:string;count:number};
export function updatePendingBadge(previous:PendingBadge|null,userId:string,count:number):PendingBadge{
  return previous?.userId===userId&&previous.count===count?previous:{userId,count};
}
// Serialize actual pending-word list writes for this browser/account. Superseded
// responses cannot clear the newer optimistic list, and old writes cannot land
// after newer ones. A duplicate flush of one ticket joins the exact work.
export function createPendingWordsWriteQueue(){
  const running=new Map<string,Promise<boolean>>(),tickets=new WeakMap<PendingWordsTicket,Promise<boolean>>();
  return {
    run(ticket:PendingWordsTicket,write:()=>Promise<boolean>):Promise<boolean>{
      const existing=tickets.get(ticket);if(existing)return existing;
      const previous=running.get(ticket.userId);
      const task=(async()=>{if(previous)await previous.catch(()=>false);try{return await write();}catch{return false;}})();
      running.set(ticket.userId,task);tickets.set(ticket,task);
      void task.then(()=>{if(running.get(ticket.userId)===task)running.delete(ticket.userId);});
      return task;
    }
  };
}
