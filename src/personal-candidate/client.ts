import {readHistoricalDiaryEvidence} from '../import-preview/historical-diary-source.ts';
import {clonePersonalJSON} from './editor.ts';
import {preserveOmittedPlanning} from './planning.ts';
import {readTodoClientEnvelope,validateTodoExpression,validateTodoOriginalLine} from './todo-capture.ts';
import {appleOriginMarker,readAppleOrigin} from './apple-origin.ts';
import {personalTypes,normalizePersonalFields} from './business.ts';
import {object,validateId,validateIdempotencyKey,validateRevision,validateTodo,validateInbox,type TodoDraft} from '../platform/domain.ts';
import {confirmedTopicNames,topicNameKey,todoTopicNamesVersion,type TodoTopicNamesReceipt} from './todo-topic-names.ts';
import type {PublicEntry} from '../platform/contracts.ts';
import type {PersonalFields,PersonalBody} from './service.ts';
import type {PersonalType} from './config.ts';
export type {PersonalFields};
export type PersonalBinding=Readonly<{ownerId:string;spaceId:string}>;
export type PersonalCommand=Readonly<{ownerId:string;spaceId:string;type:PersonalType;id:string|null;key:string;method:'POST'|'PATCH';body:PersonalBody}>;
export type PersonalState=Readonly<{phase:'idle'|'saving'|'uncertain'|'saved'|'rejected';pending:PersonalCommand|null;saved:PublicEntry|null;observed?:PublicEntry;observedTopics?:PublicEntry[];articleRevisionConflict?:true;error:string}>;
type NamedTodoReceipt={entry:PublicEntry;duplicate:boolean;topicNamesReceipt:TodoTopicNamesReceipt};
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export type PersonalFetch=(url:RequestInfo|URL,init?:RequestInit)=>Promise<Response>;
const obj=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const canonical=(value:unknown):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b,'en')).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}':JSON.stringify(value);
const freeze=<T>(value:T):T=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
function checkBinding(binding:PersonalBinding):void{if(!/^[A-Za-z0-9_-]{6,80}$/.test(binding.ownerId)||!/^[A-Za-z0-9_-]{8,80}$/.test(binding.spaceId))throw Error('本人身份或空间无效。');}
function checked(value:unknown,binding:PersonalBinding,source:'new'|'stored'='new'):PersonalCommand{
 checkBinding(binding);const raw=object(value,['ownerId','spaceId','type','id','key','method','body']);
 if(raw.ownerId!==binding.ownerId||raw.spaceId!==binding.spaceId||!personalTypes.includes(raw.type as PersonalType)||raw.method!==(raw.id===null?'POST':'PATCH'))throw Error('请求与当前本人身份或空间不符。');
 validateIdempotencyKey(raw.key);if(raw.id!==null)validateId(raw.id);
 const named=raw.type==='todo'&&obj(raw.body)&&Object.hasOwn(raw.body,'topicNames');
 const historicalTodo=source==='stored'&&raw.type==='todo'&&raw.id===null&&!named;
 const body=object(raw.body,['spaceId','confirmed','fields',...(raw.id!==null?['expectedRevision']:[]),
  ...(historicalTodo?['originalLine','expression']:[]),...(named?['topicNames']:[])]);
 if(body.spaceId!==binding.spaceId||body.confirmed!==true)throw Error('请先确认本次本人手动保存。');
 const fields=normalizePersonalFields(raw.type as string,body.fields);
 if(named){
  confirmedTopicNames(body.topicNames);
  if(!(fields as TodoDraft).personal)throw Error('请提交完整的待办关联。');
 }
 if(raw.id!==null)validateRevision(body.expectedRevision);
 if(Object.hasOwn(body,'originalLine'))validateTodoOriginalLine(body.originalLine);
 if(Object.hasOwn(body,'expression'))validateTodoExpression(body.expression);
 return freeze(clonePersonalJSON(raw) as PersonalCommand);
}
export function makePersonalCommand(binding:PersonalBinding,type:PersonalType,id:string|null,fields:PersonalFields,key:string,confirmed:boolean,expectedRevision?:number):PersonalCommand{
 return checked({...binding,type,id,key,method:id===null?'POST':'PATCH',body:{spaceId:binding.spaceId,confirmed,fields,...(id===null?{}:{expectedRevision})}},binding);
}
export function makeNamedTodoCommand(binding:PersonalBinding,id:string|null,fields:TodoDraft,topicNames:readonly string[],key:string,expectedRevision?:number):PersonalCommand{
 const command=makePersonalCommand(binding,'todo',id,fields,key,true,expectedRevision);
 return checked({...command,body:{...command.body,topicNames}},binding);
}
function matches(command:PersonalCommand,value:unknown,resolved?:TodoDraft):value is PublicEntry{
 if(!obj(value)||!obj(value.source)||!obj(value.source.original)||!obj(value.draft)||'ownerId'in value)return false;
 const original=value.source.original;if(original.marker!=='personal-manual-v1'&&!(command.id&&command.type==='todo'&&original.marker===appleOriginMarker)||original.spaceId!==command.spaceId||original.type!==command.type||value.kind!==(command.type==='todo'?'todo':'inbox')||value.syncState!=='draft'||value.externalStatus!==null||value.source.externalId!==value.id||value.source.system!=='website'||value.source.version!==1)return false;
 try{
  if(original.marker===appleOriginMarker)readAppleOrigin(original,command.spaceId);
  else if(command.type==='todo'){
   const {channel}=readTodoClientEnvelope(original,command.spaceId);
   if(command.id===null&&channel&&channel!=='owner-web')return false;
  }else{
   object(original,['marker','spaceId','type','input',...(command.type==='journal'?['historicalDiary']:[])]);
   if('historicalDiary'in original)readHistoricalDiaryEvidence(original.historicalDiary,object(original.input,['spaceId','confirmed','fields']).fields);
  }
  validateId(value.id);validateId(value.source.id);validateRevision(value.revision);
  const {topicNames,...sourceBody}=command.body;
  const fields=sourceBody.fields;
  const normalized=resolved??(command.type==='todo'?validateTodo(fields):validateInbox({...normalizePersonalFields(command.type,fields),disposition:'reference'}));
  if(canonical(command.id?preserveOmittedPlanning(command.type,fields,value.draft,normalized):normalized)!==canonical(value.draft))return false;
  return command.id?value.id===command.id&&value.revision===command.body.expectedRevision!+1:
   value.revision===1&&canonical(original.input)===canonical(topicNames?sourceBody:command.body);
 }catch{return false;}
}
function namedReceipt(command:PersonalCommand,value:unknown):NamedTodoReceipt {
 const result=object(value,['entry','duplicate','topicNamesReceipt']);
 const receipt=object(result.topicNamesReceipt,['version','labels']);
 const names=[...confirmedTopicNames(command.body.topicNames).values()];
 const fields=validateTodo(command.body.fields),relations=fields.personal;
 if(typeof result.duplicate!=='boolean'||receipt.version!==todoTopicNamesVersion||!relations||!Array.isArray(receipt.labels)||receipt.labels.length!==names.length)throw Error();
 const topics=new Map(relations.topics.map(pin=>[pin.id,pin]));
 const selected=new Set<string>();
 const labels=receipt.labels.map((item,index)=>{
  const label=object(item,['name','reference']);
  const pin=object(label.reference,['id','sourceId','revision']);
  const reference={id:validateId(pin.id),sourceId:validateId(pin.sourceId),revision:validateRevision(pin.revision)};
  const prior=topics.get(reference.id),name=names[index]!;
  if(label.name!==name||selected.has(reference.id)||prior&&canonical(prior)!==canonical(reference))throw Error();
  topics.set(reference.id,reference);
  selected.add(reference.id);
  return {name,reference};
 });
 const resolved=validateTodo({...fields,personal:{...relations,topics:[...topics.values()]}});
 if(!matches(command,result.entry,resolved))throw Error();
 return {entry:result.entry,duplicate:result.duplicate,topicNamesReceipt:{version:todoTopicNamesVersion,labels}};
}
function observedTopic(value:unknown,reference:TodoTopicNamesReceipt['labels'][number]['reference'],spaceId:string):PublicEntry&{draft:ReturnType<typeof validateInbox>} {
 const row=object(value,['id','kind','draft','source','revision','createdAt','updatedAt','syncState','externalStatus']);
 const source=object(row.source,['id','system','externalId','version','asOf','original']);
 const original=object(source.original,['marker','spaceId','type','input']);
 const input=object(original.input,['spaceId','confirmed','fields']);
 if(row.id!==reference.id||validateRevision(row.revision)<reference.revision||row.kind!=='inbox'||row.syncState!=='draft'||row.externalStatus!==null||
  source.id!==reference.sourceId||source.system!=='website'||source.externalId!==row.id||source.version!==1||
  original.marker!=='personal-manual-v1'||original.spaceId!==spaceId||original.type!=='topic'||input.spaceId!==spaceId||input.confirmed!==true)throw Error();
 normalizePersonalFields('topic',input.fields);
 const draft=validateInbox(row.draft);
 if(draft.personal?.type!=='topic'||draft.disposition!=='reference')throw Error();
 return value as PublicEntry&{draft:ReturnType<typeof validateInbox>};
}
function verifyTopicRevision(entry:ReturnType<typeof observedTopic>,label:TodoTopicNamesReceipt['labels'][number]){
 if(entry.revision!==label.reference.revision||topicNameKey(entry.draft.title)!==topicNameKey(label.name))throw Error();
}
function observedReadback(command:PersonalCommand,receipt:PublicEntry,value:unknown):value is PublicEntry{
 try{const row=object(value,['id','kind','draft','source','revision','createdAt','updatedAt','syncState','externalStatus']);validateRevision(row.revision);
  if(row.id!==receipt.id||row.kind!==receipt.kind||row.createdAt!==receipt.createdAt||row.syncState!=='draft'||row.externalStatus!==null||canonical(row.source)!==canonical(receipt.source)||Number(row.revision)<receipt.revision||typeof row.updatedAt!=='string'||!Number.isFinite(Date.parse(row.updatedAt)))return false;
  if(row.revision===receipt.revision)return canonical(value)===canonical(receipt);
  if(command.type==='todo')return canonical(validateTodo(row.draft))===canonical(row.draft);
  const draft=object(row.draft,['title','text','occurredOn','personal','disposition']);if(draft.disposition!=='reference')return false;const {disposition,...fields}=draft;void disposition;
  return canonical(validateInbox({...normalizePersonalFields(command.type,fields),disposition:'reference'}))===canonical(row.draft);
 }catch{return false;}
}
const unknown='保存结果尚未确认。请保留原请求，恢复当前本人身份后重试同一内容。';
export class PersonalMutationSession{
 private state:PersonalState=freeze({phase:'idle',pending:null,saved:null,error:''});private binding:PersonalBinding;private storage?:Store;private fetcher:PersonalFetch;private assertBinding:()=>boolean;private storageKey:string;private receiptKey:string;private knownTodoReceipt:PublicEntry|null=null;private listeners=new Set<()=>void>();private onAuthorizationLost?:()=>void;private verifyReadback=false;private uncertain=false;private invalidated=false;private controller:AbortController|null=null;private attemptGeneration=0;
 private onVerifiedReadback?:(command:PersonalCommand)=>void;
 private knownNamedReceipt:NamedTodoReceipt|null=null;
 constructor(options:{binding:PersonalBinding;storage?:Store;fetcher?:PersonalFetch;assertBinding?:()=>boolean;verifyReadback?:boolean;onAuthorizationLost?:()=>void;onVerifiedReadback?:(command:PersonalCommand)=>void}){
  this.onVerifiedReadback=options.onVerifiedReadback;
  this.onAuthorizationLost=options.onAuthorizationLost;this.verifyReadback=options.verifyReadback===true;checkBinding(options.binding);this.binding=freeze(clonePersonalJSON(options.binding));this.storage=options.storage;this.fetcher=options.fetcher??((input,init)=>fetch(input,init));this.assertBinding=options.assertBinding??(()=>true);this.storageKey='lifeos.personal.pending.v1:'+encodeURIComponent(this.binding.ownerId)+':'+encodeURIComponent(this.binding.spaceId);
  // Keep the v1 command wire format readable by the previous build.
  this.receiptKey=this.storageKey+':todo-create-receipt';
  try{
   const saved=this.storage?.getItem(this.storageKey);
   if(saved){
    if(saved.length>150000)throw Error();
    const pending=checked(JSON.parse(saved),this.binding,'stored');
    this.uncertain=true;this.state=freeze({phase:'uncertain',pending,saved:null,error:unknown});
    if(pending.body.topicNames)this.loadNamedReceipt(pending);
    else if(this.isTodoCreate(pending))this.loadTodoReceipt(pending);
   }
  }catch{this.uncertain=true;this.state=freeze({phase:'uncertain',pending:null,saved:null,error:'保留的请求无法核对，请保留当前页面。'});}
 }
 getSnapshot=():PersonalState=>this.state;
 subscribe=(listener:()=>void):(()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private update(state:PersonalState){this.state=freeze(state);this.listeners.forEach(listener=>listener());}
 private active(){return !this.invalidated&&this.assertBinding();}
 private isTodoCreate(command:PersonalCommand){return command.type==='todo'&&command.id===null;}
 private loadTodoReceipt(command:PersonalCommand){
  try{
   const saved=this.storage?.getItem(this.receiptKey);
   if(!saved||saved.length>350000)return;
   const receipt=object(JSON.parse(saved),['key','entry']);
   // An older build can settle the v1 command without touching the sidecar.
   if(receipt.key===command.key&&matches(command,receipt.entry))this.knownTodoReceipt=freeze(receipt.entry);
  }catch{/* The valid frozen command remains recoverable if its optional cache cannot be read. */}
 }
 private keepTodoReceipt(command:PersonalCommand,entry:PublicEntry){
  this.knownTodoReceipt=freeze(entry);
  try{this.storage?.setItem(this.receiptKey,JSON.stringify({key:command.key,entry}));}
  catch{/* Keep the verified receipt in memory and continue independent readback. */}
 }
 private loadNamedReceipt(command:PersonalCommand){
  try{
   const saved=this.storage?.getItem(this.receiptKey);
   if(!saved||saved.length>350000)return;
   const value=object(JSON.parse(saved),['key','receipt']);
   if(value.key===command.key)this.knownNamedReceipt=freeze(namedReceipt(command,value.receipt));
  }catch{/* Keep the verified frozen command recoverable if its optional receipt cache cannot be read. */}
 }
 private keepNamedReceipt(command:PersonalCommand,receipt:NamedTodoReceipt){
  this.knownNamedReceipt=freeze(receipt);
  try{this.storage?.setItem(this.receiptKey,JSON.stringify({key:command.key,receipt}));}
  catch{/* The same in-memory receipt can still be read back independently. */}
 }

 private keep(command:PersonalCommand){if(!this.storage)return;const serialized=JSON.stringify(command),prior=this.storage.getItem(this.storageKey);if(prior&&prior!==serialized)throw Error('当前本人空间另有未确认请求。');this.storage.setItem(this.storageKey,serialized);if(this.storage.getItem(this.storageKey)!==serialized)throw Error('无法保留本次请求，尚未发送。');}
 private clear(command:PersonalCommand){if(!this.storage)return;const prior=this.storage.getItem(this.storageKey);if(prior!==JSON.stringify(command))throw Error('保留的请求已变化。');this.storage.removeItem(this.storageKey);if(this.storage.getItem(this.storageKey)!==null)throw Error('保存回执仍未确认。');}
 invalidateBinding(){this.invalidated=true;this.attemptGeneration++;this.controller?.abort();this.controller=null;if(this.state.pending){this.uncertain=true;this.update({...this.state,phase:'uncertain',saved:null,error:unknown});}}
 cancel(){if(this.state.phase==='saving'){this.attemptGeneration++;this.controller?.abort();this.controller=null;this.uncertain=true;this.update({...this.state,phase:'uncertain',saved:null,error:unknown});}else if(this.state.phase!=='uncertain')this.update({phase:'idle',pending:null,saved:null,error:''});}
 async submit(value:PersonalCommand,verifyReadback=false){if(this.state.phase==='saving'||this.state.phase==='uncertain')return;let command:PersonalCommand;try{if(!this.active())throw Error('当前本人身份或空间已变化，未发送。');command=checked(value,this.binding);this.keep(command);}catch(error){this.update({phase:'rejected',pending:null,saved:null,error:error instanceof Error?error.message:'请求未发送。'});return;}this.knownTodoReceipt=null;this.uncertain=false;this.update({phase:'saving',pending:command,saved:null,error:''});await this.send(command,verifyReadback);}
 async retry(verifyReadback=false){if(this.state.phase!=='uncertain'||!this.state.pending||!this.active())return;const command=this.state.pending;this.update({...this.state,phase:'saving',error:''});await this.send(command,verifyReadback);}
 private authorizationLost(response:Response,enabled:boolean){if(enabled&&(response.status===401||response.status===403)){this.onAuthorizationLost?.();throw Error('当前会话权限已失效。');}}
 private async send(command:PersonalCommand,verifyReadback=false){
  if(this.state.phase!=='saving'||this.state.pending!==command)return;
  const generation=++this.attemptGeneration,controller=new AbortController(),current=()=>generation===this.attemptGeneration;this.controller=controller;
  try{
   if(!this.active())throw Error();
   const named=command.body.topicNames!==undefined;
   const needsReadback=this.verifyReadback||verifyReadback||named;
   let resolved=this.knownNamedReceipt;
   let receipt=named?resolved?.entry??null:this.isTodoCreate(command)?this.knownTodoReceipt:null;
   const recoveringTodoReceipt=receipt!==null;
   const verifyScope=verifyReadback||recoveringTodoReceipt||named;
   if(!receipt){
    const response=await this.fetcher('/api/platform/personal/'+command.type+(command.id?'/'+command.id:''),{method:command.method,headers:{'content-type':'application/json','idempotency-key':command.key},credentials:'same-origin',body:JSON.stringify(command.body),signal:controller.signal});
    if(!current()||!this.active())return;
    this.authorizationLost(response,verifyScope);
    const value:unknown=await response.json();
    if(!current())return;
    if(!this.active()||controller.signal.aborted)throw Error();
    // Authentication can be lost after commit, so it cannot release the original command.
    if(response.status>=400&&response.status<500&&obj(value)&&obj(value.error)&&typeof value.error.code==='string'){
     if(this.uncertain||response.status===401||response.status===403)throw Error();
     this.clear(command);
     this.update({phase:'rejected',pending:null,saved:null,...(command.type==='article'&&value.error.code==='REVISION_CONFLICT'?{articleRevisionConflict:true as const}:{}),error:value.error.code==='REVISION_CONFLICT'?'版本冲突：请重新读取当前记录，核对后再保存。':value.error.code==='REFERENCE_CONFLICT'?'关联版本冲突：请重新选择当前来源后保存。':value.error.code==='TOPIC_NAME_AMBIGUOUS'?'有多个同名标签，请重新读取并明确选择其中一个。':'请求未被接受，请重新核对本人身份、内容或版本。'});
     return;
    }
    if(!(response.status===200||command.method==='POST'&&response.status===201))throw Error();
    if(named){
     resolved=namedReceipt(command,value);
     receipt=resolved.entry;
     this.keepNamedReceipt(command,resolved);
    }else{
     if(!obj(value)||typeof value.duplicate!=='boolean'||!matches(command,value.entry))throw Error();
     receipt=value.entry;
     if(needsReadback&&this.isTodoCreate(command))this.keepTodoReceipt(command,receipt);
    }
   }
   let observed:PublicEntry|undefined;
   const observedTopics:PublicEntry[]=[];
   if(needsReadback||recoveringTodoReceipt){
    const read=await this.fetcher('/api/platform/personal/'+command.type+'/'+receipt.id,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
    if(!current()||!this.active())return;
    this.authorizationLost(read,verifyScope);
    const detail:unknown=await read.json();
    if(!current())return;
    if(!this.active()||controller.signal.aborted||!read.ok||!obj(detail)||!observedReadback(command,receipt,detail.entry))throw Error();
    observed=detail.entry;
    for(const label of resolved?.topicNamesReceipt.labels??[]){
     const topicPath='/api/platform/personal/topic/'+label.reference.id;
     const options={credentials:'same-origin' as const,cache:'no-store' as const,signal:controller.signal};
     const topic=await this.fetcher(topicPath,options);
     if(!current()||!this.active())return;
     this.authorizationLost(topic,verifyScope);
     const payload:unknown=await topic.json();
     if(!current())return;
     if(!topic.ok||!obj(payload)||!this.active())throw Error();
     const latest=observedTopic(payload.entry,label.reference,command.spaceId);
     if(latest.revision===label.reference.revision)verifyTopicRevision(latest,label);
     else{
      // A rename can advance the original. Read the exact receipt revision,
      // and use the latest verified title only for the current catalog.
      const {revision,sourceId}=label.reference;
      const history=await this.fetcher(topicPath+'/history?'+new URLSearchParams({revision:String(revision),sourceId}),options);
      if(!current()||!this.active())return;
      this.authorizationLost(history,verifyScope);
      const original:unknown=await history.json();
      if(!current())return;
      if(!history.ok||!this.active()||!obj(original)||original.scope!=='topic-record-revision-v1')throw Error();
      const pinned=observedTopic(original.entry,label.reference,command.spaceId);
      if(canonical(pinned.source)!==canonical(latest.source))throw Error();
      verifyTopicRevision(pinned,label);
     }
     observedTopics.push(latest);
    }
    const check=await this.fetcher('/api/platform/personal/status',{credentials:'same-origin',cache:'no-store',signal:controller.signal});
    if(!current()||!this.active())return;
    this.authorizationLost(check,verifyScope);
    const status:unknown=await check.json();
    if(!current())return;
    if(verifyScope&&(!obj(status)||status.scope!=='personal-manual-candidate'||status.ownerId!==this.binding.ownerId||status.spaceId!==this.binding.spaceId||status.storageVerified!==true||status.writable!==true||(command.type==='article'?status.articleEnabled!==true:!Array.isArray(status.allowedTypes)||!status.allowedTypes.includes(command.type)||named&&!status.allowedTypes.includes('topic')))){
     this.onAuthorizationLost?.();throw Error('当前身份或空间已变化。');
    }
    if(!this.active()||!check.ok||!obj(status)||status.ownerId!==this.binding.ownerId||status.spaceId!==this.binding.spaceId||status.storageVerified!==true)throw Error();
    this.onVerifiedReadback?.(command);
   }
   this.clear(command);
   if(this.knownTodoReceipt||this.knownNamedReceipt){
    this.knownTodoReceipt=null;
    this.knownNamedReceipt=null;
    // The command was settled first. A leftover sidecar is ignored on reload.
    try{this.storage?.removeItem(this.receiptKey);}catch{/* The old command is already cleared. */}
   }
   this.update({phase:'saved',pending:null,saved:receipt,...(observed?{observed}:{}),...(observedTopics.length?{observedTopics}:{}),error:''});
  }catch{
   if(current()){this.uncertain=true;this.update({phase:'uncertain',pending:command,saved:null,error:unknown});}
  }finally{
   if(current()&&this.controller===controller)this.controller=null;
  }
 }
}
