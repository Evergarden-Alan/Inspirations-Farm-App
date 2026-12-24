export type Slot={ruleId:string;slotId:string;localStartDate:string;title:string;startsAt:string;endsAt:string|null};
export type TodayExtras={date:string;revision:string;coverage:'complete'|'partial';slots:Slot[]};
function valid(ok:unknown): asserts ok {
  if(!ok)throw new Error('invalid_today');
}
function fields(x:unknown, keys:string[]): asserts x is Record<string, unknown>{
  valid(x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k)));
}
function identifier(x:unknown): asserts x is string {
  valid(typeof x==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(x));
}
function moment(x:unknown):number {
  valid(typeof x==='string' && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:00\+08:00$/.test(x));
  const ms=Date.parse(x);
  valid(Number.isFinite(ms) && new Date(ms+8*3600000).toISOString().slice(0,19)===x.slice(0,19));
  return ms;
}
export function validateToday(target:string,body:unknown):TodayExtras {
  valid(/^20\d{2}-\d{2}-\d{2}$/.test(target));
  const lo=moment(target+'T04:00:00+08:00'),hi=lo+86400000;
  fields(body,['date','revision','coverage','slots']);
  valid(body.date===target && (body.coverage==='complete'||body.coverage==='partial'));
  identifier(body.revision);
  valid(Array.isArray(body.slots) && body.slots.length<=128);
  const seen=new Set<string>();
  const slots=body.slots.map((x:unknown):Slot=>{
    fields(x,['ruleId','slotId','localStartDate','title','startsAt','endsAt']);
    const {title,ruleId,slotId,startsAt,endsAt,localStartDate}=x;
    identifier(ruleId);identifier(slotId);
    valid(typeof title==='string'&&title.trim()===title&&title.length>0&&Array.from(title).length<=120);
    valid(!Array.from(title).some(c=>{const n=c.charCodeAt(0);return n<32||(n>=127&&n<=159)}));
    valid(typeof startsAt==='string'&&localStartDate===startsAt.slice(0,10));
    const start=moment(startsAt);
    const key=[ruleId,localStartDate,slotId].join(':');valid(!seen.has(key));seen.add(key);
    if(endsAt===null)valid(lo<=start && start<hi);
    else {valid(typeof endsAt==='string');const end=moment(endsAt);valid(start<end && end-start<86400000 && start<hi && end>lo)}
    return {ruleId,slotId,localStartDate,title,startsAt,endsAt};
  });
  const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
  slots.sort((a,b)=>cmp(a.startsAt,b.startsAt)||cmp(a.ruleId,b.ruleId)||cmp(a.slotId,b.slotId));
  return {date:target,revision:body.revision,coverage:body.coverage,slots};
}
