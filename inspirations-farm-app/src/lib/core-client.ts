import {validateToday, type TodayExtras} from './today-contract';

type Options={request:(date:string,signal:AbortSignal)=>Promise<Response>;signal:AbortSignal;budgetMs?:number};

const MAX_BYTES = 131072;

export async function readCoreToday(target:string, opts:Options):Promise<TodayExtras>{
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const budget=Math.min(1500,opts.budgetMs??1500);
  const deadline=performance.now()+budget;
  const timer=setTimeout(stop,budget);
  const cancelled=new Promise<never>((_,reject)=>{
    controller.signal.addEventListener('abort',()=>reject(new Error('unavailable')),{once:true});
  });
  opts.signal.addEventListener('abort',stop,{once:true});
  const work=async()=>{
    const res=await opts.request(target,controller.signal);
    if(res.status!==200 || !res.body || controller.signal.aborted){
      void res.body?.cancel().catch(()=>{}); throw new Error('unavailable');
    }
    const reader=res.body.getReader(); const bytes=new Uint8Array(MAX_BYTES); let size=0;
    const cancelRead=()=>{void reader.cancel().catch(()=>{})};
    controller.signal.addEventListener('abort',cancelRead,{once:true});
    try{
      while(true){
        const {value,done}=await reader.read(); if(done) break;
        if(size+value.length>bytes.length){cancelRead();throw new Error('unavailable')}
        bytes.set(value,size);size+=value.length;
      }
      const value=validateToday(target,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size))));
      if(controller.signal.aborted || performance.now()>deadline)throw new Error('unavailable');
      return value;
    }finally{
      controller.signal.removeEventListener('abort',cancelRead);reader.releaseLock();
    }
  };
  try{
    if(opts.signal.aborted)throw new Error('unavailable');
    return await Promise.race([work(),cancelled]);
  }catch{throw new Error('unavailable')}
  finally{clearTimeout(timer);opts.signal.removeEventListener('abort',stop);}
}
