// Short-lived account/date keyed cache for secondary reads only.
// A mutation invalidates the exact key; an older in-flight result is not
// published as fresh. Failed reads never advance the freshness window.
export function createActivityReadCache<T>(now=Date.now){
  type Entry={version:number;cached?:{value:T;at:number;version:number};flight?:Promise<T>};
  const entries=new Map<string,Entry>();
  const entry=(key:string)=>{let e=entries.get(key);if(!e){e={version:0};entries.set(key,e);}return e;};
  return {
    invalidate(key:string){entry(key).version++;},
    peekFresh(key:string,ttl:number):T|undefined{
      const e=entries.get(key),v=e?.cached;
      return v&&v.version===e?.version&&now()>=v.at&&now()-v.at<ttl?v.value:undefined;
    },
    read(key:string,ttl:number,load:()=>Promise<T>,force=false):Promise<T>{
      const e=entry(key);
      if(e.flight)return e.flight;
      if(!force&&e.cached&&e.cached.version===e.version&&now()>=e.cached.at&&now()-e.cached.at<ttl)return Promise.resolve(e.cached.value);
      const task=(async()=>{
        for(let n=0;n<3;n++){
          const version=e.version;
          const value=await load();
          if(version!==e.version)continue;
          e.cached={value,at:now(),version};return value;
        }
        throw Error("Secondary read changed repeatedly; retry");
      })();
      e.flight=task;const clear=()=>{if(e.flight===task)e.flight=undefined;};void task.then(clear,clear);return task;
    }
  };
}
export const sgActivityDay=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Singapore"});
export const activityKey=(userId:string,day:string)=>JSON.stringify([userId,day]);
export function createMutationCoalescer(run:()=>void,delay=800,maxDelay=2000,now=Date.now){
  let timer:ReturnType<typeof setTimeout>|null=null,first:number|null=null;
  const cancel=()=>{if(timer!==null)clearTimeout(timer);timer=null;first=null;};
  return {schedule(){if(first===null)first=now();if(timer!==null)clearTimeout(timer);timer=setTimeout(()=>{timer=null;first=null;run();},Math.max(0,Math.min(delay,first+maxDelay-now())));},cancel};
}
