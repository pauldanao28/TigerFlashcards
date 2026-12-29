import {splitSentences,stripFurigana} from "./japaneseText";
export function shadowingSentences(text:string):string[]{
  return splitSentences(text).filter(part=>part.speakable).map(part=>part.text).filter(part=>/[\p{L}\p{N}]/u.test(stripFurigana(part)));
}
export type ShadowCursor={index:number;total:number;phase:"ready"|"finishing"|"complete";lookup:boolean};
export function createShadowCursor(total:number):ShadowCursor{return {index:0,total,phase:"ready",lookup:false};}
export function advanceShadowCursor(state:ShadowCursor,expectedIndex:number):ShadowCursor{
  if(state.lookup||state.phase!=="ready"||state.total<1||state.index!==expectedIndex)return state;
  return state.index===state.total-1?{...state,phase:"finishing"}:{...state,index:state.index+1};
}
export function settleShadowPass(state:ShadowCursor,success:boolean):ShadowCursor{
  return state.phase==="finishing"?{...state,phase:success?"complete":"ready"}:state;
}
export function restartShadowPass(state:ShadowCursor):ShadowCursor{
  return state.phase==="complete"?createShadowCursor(state.total):state;
}
export function setShadowLookup(state:ShadowCursor,lookup:boolean):ShadowCursor{
  return state.phase==="ready"&&state.lookup!==lookup?{...state,lookup}:state;
}
type SpeechDriver={speak:(text:string,options:{rate:number;onEnd:()=>void;onError:()=>void;requireJapaneseVoice:true})=>boolean|void;stop:()=>void};
export function createShadowSpeech(driver:SpeechDriver,onState:(state:"idle"|"playing"|"unavailable")=>void){
  let generation=0,timer:ReturnType<typeof setTimeout>|null=null;
  const clear=()=>{if(timer!==null){clearTimeout(timer);timer=null;}};
  const stop=()=>{generation++;clear();driver.stop();onState("idle");};
  return {
    stop,
    replay(text:string,rate:1|0.75){
      stop();const token=generation;
      const done=(state:"idle"|"unavailable")=>{if(token===generation){generation++;clear();onState(state);}};
      onState("playing");
      try{
        const started=driver.speak(stripFurigana(text),{rate,onEnd:()=>done("idle"),onError:()=>done("unavailable"),requireJapaneseVoice:true});
        if(started===false){done("unavailable");return;}
        // Some browsers drop a speech request without callback. Never advance;
        // release the UI and let the learner replay or continue silently.
        if(token===generation)timer=setTimeout(()=>{if(token===generation){generation++;driver.stop();clear();onState("unavailable");}},Math.max(6000,Math.min(60000,text.length*400/rate)));
      }catch{done("unavailable");}
    }
  };
}
