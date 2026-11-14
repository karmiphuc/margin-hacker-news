// Personal state is deliberately outside the archive/backup prefixes.
// Only password sessions may access it; the archive updater never may.
import {session} from './auth.js';
const KEY='personal/state-v1.json';
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json','Cache-Control':'private, no-store','Vary':'Cookie'}});
const MAX_BYTES=5*1024*1024;
import {validRecord,validOperation} from '../public/sync-schema.js';
export {validRecord,validOperation};
export function applyOperations(current,ops){const next={revision:current.revision,records:{...current.records},seen:{...(current.seen||{})}},ack=[];
 for(const op of ops){const key=op.kind+':'+op.id,old=next.records[key];ack.push(op.opId);
  if(next.seen[op.opId])continue;next.seen[op.opId]=true;
  if(old?.opId===op.opId||op.seed&&old)continue;
  // A stale add must not resurrect a deletion from another/offline device.
  // A deliberate re-add after observing that tombstone is allowed.
  const deleted=old&&(old.value===false||old.value===null);
  if(deleted&&op.base<old.version&&op.value!==false&&op.value!==null)continue;
  next.records[key]={kind:op.kind,id:op.id,value:op.value,version:++next.revision,opId:op.opId};
 }
 return {next,ack};
}
async function input(request){const reader=request.body?.getReader();if(!reader)throw Error();let size=0,text='';const decoder=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel();throw Error()}text+=decoder.decode(value,{stream:true})}return JSON.parse(text+decoder.decode());}
export async function syncRoute(request,env){if(!await session(request,env))return json({error:'Unlock Margin to sync personal data.'},401);
 if(request.method==='GET'){const data=await env.BUCKET.get(KEY);const state=data?await data.json():{revision:0,records:{}};return json({revision:state.revision,records:state.records})}
 if(request.method!=='POST')return json({error:'Method not allowed'},405);
 if(request.headers.get('origin')!==new URL(request.url).origin)return json({error:'Origin not allowed'},403);
 let body;try{body=await input(request)}catch{return json({error:'Invalid or oversized sync request.'},400)}
 if(!Array.isArray(body?.operations)||body.operations.length>200||!body.operations.every(validOperation))return json({error:'Invalid sync operations.'},400);
 for(let attempt=0;attempt<6;attempt++){
  const obj=await env.BUCKET.get(KEY),current=obj?await obj.json():{revision:0,records:{}};
  const {next,ack}=applyOperations(current,body.operations);const serialized=JSON.stringify(next);
  if(new TextEncoder().encode(serialized).byteLength>MAX_BYTES)return json({error:'Personal sync storage is full. Export your device data for safekeeping.'},413);
  if(JSON.stringify(next)===JSON.stringify(current))return json({revision:next.revision,records:next.records,ack});
  const written=await env.BUCKET.put(KEY,serialized,{onlyIf:obj?{etagMatches:obj.etag}:{etagDoesNotMatch:'*'}});
  if(written!==null)return json({revision:next.revision,records:next.records,ack});
 }
 return json({error:'Sync is busy. Your changes remain on this device.'},409);
}
