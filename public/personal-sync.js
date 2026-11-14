import {validRecord} from './sync-schema.js';
// One IndexedDB transaction commits each local edit and its outbox together.
// The server snapshot never replaces edits made while a request is in flight.
export class PersonalSync {
 constructor(database,{fetcher=(...args)=>globalThis.fetch(...args),onState=()=>{},onStatus=()=>{}}={}){this.database=database;this.fetcher=fetcher;this.onState=onState;this.onStatus=onStatus;this.running=null;this.stopped=false;}
 async transact(change){const database=await this.database;return new Promise((resolve,reject)=>{const tx=database.transaction('personalSync','readwrite'),store=tx.objectStore('personalSync'),get=store.get('state');let result;get.onsuccess=()=>{try{result=change(get.result||{id:'state',records:{},pending:{},migrated:false});store.put(result)}catch(e){reject(e);tx.abort()}};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Device storage could not save your changes.'))})}
 async current(){const database=await this.database;return new Promise((resolve,reject)=>{const tx=database.transaction('personalSync'),r=tx.objectStore('personalSync').get('state');tx.oncomplete=()=>resolve(r.result||{id:'state',records:{},pending:{}});tx.onerror=()=>reject(tx.error)})}
 operation(kind,id,value,base=0,seed=false){return {kind,id,value,base,seed,opId:crypto.randomUUID()}}
 async initialize(legacy){const state=await this.transact(s=>{s.generation||=crypto.randomUUID();if(s.signedOut){delete s.signedOut;delete s.signingOutUntil;}if(s.signingOutUntil&&s.signingOutUntil<Date.now())delete s.signingOutUntil;if(s.migrated)return s;s.migrated=true;
 // Retain the pre-sync values for export/recovery; never upload this backup.
 s.legacyBackup=legacy;
 for(const [kind,values] of [['bookmark',legacy.bookmarks],['read',legacy.read],['comment',legacy.comments]])for(const value of values){const id=kind==='comment'?value.id:value,key=kind+':'+id;if(!Number.isSafeInteger(id)||id<1||kind==='comment'&&!validRecord(value)){s.migrationSkipped=(s.migrationSkipped||0)+1;continue;}s.pending[key]=this.operation(kind,id,kind==='comment'?value:true,0,true)}return s});this.emit(state);return state;}
 emit(s){const visible={...s.records};for(const [key,op] of Object.entries(s.pending))visible[key]=op;this.onState(Object.values(visible));return s;}
 async refresh(){return this.emit(await this.current())}
 async edit(kind,id,value){if(!Number.isSafeInteger(id)||id<1||kind==='comment'&&value!==null&&!validRecord(value))throw Error('Invalid reading data.');if(this.stopped)throw Error('Signing out.');const s=await this.transact(s=>{if(s.signingOutUntil>Date.now())throw Error('Signing out in another tab.');const key=kind+':'+id;if(kind==='read'&&(s.pending[key]||s.records[key])?.value===value)return s;s.pending[key]=this.operation(kind,id,value,s.records[key]?.version||0,false);return s});this.emit(s);this.onStatus('Changes saved on this device · waiting to sync');this.schedule();}
 async toggleBookmark(id){if(this.stopped)throw Error('Signing out.');const s=await this.transact(s=>{if(s.signingOutUntil>Date.now())throw Error('Signing out in another tab.');const key='bookmark:'+id,old=s.pending[key]||s.records[key];s.pending[key]=this.operation('bookmark',id,!old?.value,s.records[key]?.version||0,false);return s});this.emit(s);this.schedule();}
 async importValues(legacy){if(![legacy.bookmarks,legacy.read].every(a=>Array.isArray(a)&&a.every(id=>Number.isSafeInteger(id)&&id>0))||!Array.isArray(legacy.comments)||!legacy.comments.every(validRecord))throw Error('Invalid device data. Nothing was imported.');if(this.stopped)throw Error('Signing out.');const s=await this.transact(s=>{if(s.signingOutUntil>Date.now())throw Error('Signing out in another tab.');for(const [kind,values] of [['bookmark',legacy.bookmarks],['read',legacy.read],['comment',legacy.comments]])for(const value of values){const id=kind==='comment'?value.id:value,key=kind+':'+id,old=s.pending[key]||s.records[key];if(!old?.value)s.pending[key]=this.operation(kind,id,kind==='comment'?value:true,s.records[key]?.version||0,false)}return s});this.emit(s);this.schedule();}
 schedule(){clearTimeout(this.timer);if(!this.stopped)this.timer=setTimeout(()=>this.sync().catch(()=>{}),400)}
 async sync(){if(this.stopped)return false;if(this.running)return this.running;this.running=this.perform().finally(()=>{this.running=null});return this.running;}
 async perform(){try{this.onStatus('Syncing private reading data…');for(let batch=0;batch<1000;batch++){
  if(this.stopped)return false;
  // Persist the exact batch before sending. Another tab/reopened page must
  // acknowledge this batch before sending an edit that supersedes it.
  const prepared=await this.transact(s=>{if(s.signedOut)throw Error('Signed out.');s.generation||=crypto.randomUUID();if(s.inflight?.length)return s;s.inflight=[];let bytes=0;for(const op of Object.values(s.pending)){const size=new TextEncoder().encode(JSON.stringify(op)).byteLength;if(s.inflight.length&&(s.inflight.length>=100||bytes+size>1000000))break;s.inflight.push({...op});bytes+=size;}return s});
  const operations=prepared.inflight||[];
  const response=await this.fetcher('/api/personal-sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operations}),cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(response.status===401)throw Error('Unlock Margin online to resume sync. Your device data is safe.');
  if(!response.ok)throw Error(response.status===413?'Sync storage is full. Export device data in Settings.':'Sync unavailable · changes remain on this device');
  const remote=await response.json();if(!remote.records||!Number.isSafeInteger(remote.revision)||!Array.isArray(remote.ack))throw Error('Invalid sync response.');
  const acknowledged=new Set(remote.ack);const next=await this.transact(s=>{
   if(s.signedOut||s.generation!==prepared.generation)throw Error('Sync session changed.');
   // Another tab can have applied a newer response. Never roll it back.
   for(const [key,record] of Object.entries(remote.records))if(!s.records[key]||s.records[key].version<record.version)s.records[key]=record;
   for(const [key,op] of Object.entries(s.pending)){if(acknowledged.has(op.opId))delete s.pending[key];else{const sent=operations.find(x=>x.kind+':'+x.id===key);const returned=remote.records[key];if(sent&&acknowledged.has(sent.opId)&&returned?.opId===sent.opId)op.base=Math.max(op.base,returned.version);}}s.inflight=(s.inflight||[]).filter(op=>!acknowledged.has(op.opId));if(s.signingOutUntil)s.signingOutUntil=Date.now()+120000;s.lastSync=new Date().toISOString();return s;
  });this.emit(next);
  if(!Object.keys(next.pending).length){this.onStatus('Synced privately · '+new Date(next.lastSync).toLocaleTimeString()+(next.migrationSkipped?' · '+next.migrationSkipped+' invalid legacy items kept only in your export backup':''));return true;}
 }
 throw Error('More changes waiting to sync. Keep Margin open online.');
 }catch(e){this.onStatus(e.message||'Offline · changes remain on this device');return false;}}
 async clearForSignout(){const database=await this.database;return new Promise((resolve,reject)=>{const names=[...database.objectStoreNames],tx=database.transaction(names,'readwrite'),store=tx.objectStore('personalSync'),r=store.get('state');r.onsuccess=()=>{const s=r.result;if(!s||!(s.signingOutUntil>Date.now())||Object.keys(s.pending).length||s.inflight?.length){tx.abort();return}for(const name of names)tx.objectStore(name).clear();store.put({id:'state',records:{},pending:{},migrated:true,generation:crypto.randomUUID(),signedOut:true,signingOutUntil:Number.MAX_SAFE_INTEGER})};tx.oncomplete=resolve;tx.onabort=()=>reject(Error('Device clearing stopped because sync state changed. Reload online before trying again.'));tx.onerror=()=>reject(tx.error)})}
 async freezeEdits(freeze){return this.transact(s=>{if(freeze)s.signingOutUntil=Date.now()+120000;else delete s.signingOutUntil;return s})}
 async stop(){clearTimeout(this.timer);this.stopped=true;if(this.running)await this.running;}
}
