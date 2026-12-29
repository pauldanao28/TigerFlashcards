// Pure, synthetic server contract. It is NOT the existing database schema/RPC.
// No client/DB/network integration until legacy cutover is approved and proved.
import {applyGradeDelta,blankGradeScore,gradeFingerprint,validateGradeEvent,BATCH_MAX_EVENTS,type GradeBatchResult,type GradeEvent,type GradeReceipt,type GradeScore} from "./studyGradeBatchModel";
type Review={account:string;eventId:string;cardId:string;direction:"jp_to_en"|"en_to_jp";passed:boolean;reviewedAt:string;previousReviewedAt:string|null};
export type ReferenceServer={scores:Record<string,GradeScore>;receipts:Record<string,{fingerprint:string;cardId:string;scoreEpoch:string;outcome:"accepted"|"already-reviewed"}>;reviews:Review[]};
export const blankReferenceServer=():ReferenceServer=>({scores:{},receipts:{},reviews:[]});
const key=(account:string,id:string)=>JSON.stringify([account,id]);
export const referenceScore=(state:ReferenceServer,account:string,cardId:string)=>state.scores[key(account,cardId)];
export function applyReferenceBatch(state:ReferenceServer,account:string,events:GradeEvent[],now:number,authorize:(event:GradeEvent)=>boolean):{state:ReferenceServer;result:GradeBatchResult}{
  if(!events.length||events.length>BATCH_MAX_EVENTS||new Set(events.map(e=>e.eventId)).size!==events.length||events.some(e=>!validateGradeEvent(e)||e.account!==account||Date.parse(e.reviewedAt)>now+300_000))throw Error("Invalid or unauthorized batch");
  // A synthetic transaction: no mutation of input if validation or scoring throws.
  const next:ReferenceServer=structuredClone(state),receipts:GradeReceipt[]=[],scoreIds=new Set<string>();
  const conflict=(event:GradeEvent,reason:string)=>receipts.push({eventId:event.eventId,cardId:event.cardId,fingerprint:gradeFingerprint(event),outcome:"conflict",reason});
  for(const event of events){
    const eventKey=key(account,event.eventId),cardKey=key(account,event.cardId),fingerprint=gradeFingerprint(event);
    if(!authorize(event)){conflict(event,"Card/deck membership or score epoch changed");continue;}
    const prior=next.receipts[eventKey];
    if(prior){
      if(prior.fingerprint!==fingerprint){conflict(event,"Same UUID has a different payload");continue;}
      const canonical=next.scores[cardKey];
      if(!canonical||canonical.scoreEpoch!==event.scoreEpoch){conflict(event,"Score reset since acknowledgement");continue;}
      receipts.push({eventId:event.eventId,cardId:event.cardId,fingerprint,outcome:"duplicate"});scoreIds.add(cardKey);continue;
    }
    // Existing split review queues may have already committed a UUID without
    // its absolute score. There is no provable delta; refuse to convert/replay.
    if(next.reviews.some(row=>row.account===account&&row.eventId===event.eventId)){conflict(event,"Legacy review UUID without grade receipt; reconcile explicitly");continue;}
    const current=next.scores[cardKey]??blankGradeScore(account,event.cardId,event.scoreEpoch);
    if(current.scoreEpoch!==event.scoreEpoch){conflict(event,"Score generation changed");continue;}
    const applied=applyGradeDelta(current,event);next.scores[cardKey]=applied.score;
    if(applied.review&&event.action.kind==="grade"){
      // Match the verified legacy queued RPC's prior-event calculation; no
      // retroactive neighbor gap rewrite is attempted in this draft.
      const previous=next.reviews.filter(r=>r.account===account&&r.cardId===event.cardId&&Date.parse(r.reviewedAt)<Date.parse(event.reviewedAt)).sort((a,b)=>Date.parse(b.reviewedAt)-Date.parse(a.reviewedAt))[0];
      next.reviews.push({account,eventId:event.eventId,cardId:event.cardId,direction:event.action.direction,passed:event.action.passed,reviewedAt:event.reviewedAt,previousReviewedAt:previous?.reviewedAt??null});
    }
    next.receipts[eventKey]={fingerprint,cardId:event.cardId,scoreEpoch:event.scoreEpoch,outcome:applied.outcome};
    receipts.push({eventId:event.eventId,cardId:event.cardId,fingerprint,outcome:applied.outcome});scoreIds.add(cardKey);
  }
  return {state:next,result:{receipts,scores:[...scoreIds].map(id=>next.scores[id])}};
}
