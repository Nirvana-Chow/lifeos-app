import {diarySourceDigest} from '../import-preview/historical-diary.ts';
import {readHistoricalDiaryEvidence} from '../import-preview/historical-diary-source.ts';
import {matchesPersonalSearchDate,personalMonthDayPageSize,personalSearchRecordDate,readPersonalSearchDateRange,readPersonalSearchPage,type PersonalSearchDateRange} from './search-dates.ts';
import {getRecordableRecipe} from '../cooking/catalog.ts';
import type {CookingRecipePin} from '../cooking/log-domain.ts';
import {parseCookingRecipeSource} from '../cooking/recipe-source.ts';
import {RequirementsService} from '../requirements-candidate/service.ts';
import {RequirementSupportService} from '../requirement-support-candidate/service.ts';
import {lockPersonalRecords} from './personal-record-locks.ts';
import {reminderSourceDigest} from '../import-preview/reminders.ts';
import {appleOriginMarker,readAppleOrigin} from './apple-origin.ts';
import {normalizePersonalFields,personalTypes,personalReferences,type ObjectFields} from './business.ts';
import {preserveOmittedPlanning} from './planning.ts';
import {readManualTodoSource,validateTodoExpression,validateTodoOriginalLine,type TodoCaptureChannel,type TodoExpression} from './todo-capture.ts';
import {confirmedTopicNames,topicNameKey,todoTopicNamesVersion,type TodoTopicNamesReceipt} from './todo-topic-names.ts';
import {extendedMediaKind} from '../personal-media/domain.ts';
import {createHash,randomUUID} from 'node:crypto';
import {PlatformError,object,validateId,validateIdempotencyKey,validateRevision,validateTodo,validateInbox,type TodoDraft,type InboxDraft} from '../platform/domain.ts';
import type {PlatformRepository,StoredEntry,PublicEntry,MutationResult,Transaction} from '../platform/contracts.ts';
import {compareWindowKeys,windowKey} from '../platform/window-domain.ts';
import type {PersonalConfig,PersonalType} from './config.ts';
export type PersonalGuard=()=>Promise<void>;
export type PersonalFields=TodoDraft|ObjectFields|Pick<InboxDraft,'title'|'text'|'occurredOn'>;
export type PersonalBody={spaceId:string;confirmed:true;fields:PersonalFields;expectedRevision?:number;originalLine?:string;expression?:TodoExpression;topicNames?:readonly string[]};
export type PersonalPage={items:PublicEntry[];truncated:boolean;scanned:number;limit:number;scope:'bounded-window';total:null};
const fail=(status:number,code:string,message:string):never=>{throw new PlatformError(status,code,message);};
const missing=():never=>fail(404,'NOT_FOUND','没有可访问的本人记录。');
const canonical=(value:unknown):string=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b,'en')).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}':JSON.stringify(value);
const publicEntry=(entry:StoredEntry):PublicEntry=>{const{ownerId,...result}=structuredClone(entry);void ownerId;return result;};
function newPersonalEntry(ownerId:string,spaceId:string,type:PersonalType,draft:StoredEntry['draft'],input:unknown,now:string):StoredEntry{
 const id=randomUUID();
 return {id,ownerId,kind:type==='todo'?'todo':'inbox',draft,
  source:{id:randomUUID(),system:'website',externalId:id,version:1,asOf:now,original:{marker:'personal-manual-v1',spaceId,type,input}},
  revision:1,createdAt:now,updatedAt:now,syncState:'draft',externalStatus:null};
}
function cookingRecipe(fields:PersonalFields|PublicEntry['draft']):CookingRecipePin|null {
 const personal='personal' in fields?fields.personal:undefined;
 return personal&&'type' in personal&&personal.type==='cooking'?personal.recipe:null;
}

// IDs are hashes of the stable upstream path or title, independent of revision.
function storedCookingPin(pin:CookingRecipePin|null):boolean {
 if(!pin)return true;
 const source=parseCookingRecipeSource(pin.sourceUrl);
 return !!source&&createHash('sha256').update(source.hashInput).digest('hex').slice(0,16)===pin.id;
}

function checkNewCookingPin(fields:PublicEntry['draft'], previous?:PublicEntry['draft']):void {
 const pin=cookingRecipe(fields);
 if(!pin)return;
 const old=previous?cookingRecipe(previous):null;
 if(old?.id===pin.id&&old.sourceUrl===pin.sourceUrl)return;
 if(!storedCookingPin(pin)||getRecordableRecipe(pin.id)?.sourceUrl!==pin.sourceUrl) {
  fail(400,'INVALID_COOKING_RECIPE','请选择当前菜谱库中的固定菜谱来源。');
 }
}

const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function personalEntryType(entry:PublicEntry|StoredEntry,spaceId:string):PersonalType|null{
 const source=entry.source,original=source?.original;
 if(!obj(original)||!['personal-manual-v1',appleOriginMarker].includes(String(original.marker))||original.spaceId!==spaceId||source.system!=='website'||source.externalId!==entry.id||source.version!==1||entry.syncState!=='draft'||entry.externalStatus!==null)return null;
 if(original.marker===appleOriginMarker){try{const origin=readAppleOrigin(original,spaceId);if(reminderSourceDigest(origin.source)!==origin.sourceDigest)return null;validateTodo(entry.draft);validateId(entry.id);validateId(source.id);validateRevision(entry.revision);return entry.kind==='todo'?'todo':null;}catch{return null;}}
 if(!obj(original.input)||original.input.spaceId!==spaceId||original.input.confirmed!==true)return null;
 const type=personalTypes.includes(original.type as PersonalType)&&entry.kind===(original.type==='todo'?'todo':'inbox')?original.type as PersonalType:null;
 if(!type)return null;
 try{
  validateId(entry.id);validateId(source.id);validateRevision(entry.revision);
  if(type==='todo'){
   readManualTodoSource(original,spaceId);validateTodo(entry.draft);
  }else{
   object(original,['marker','spaceId','type','input',...(type==='journal'?['historicalDiary']:[])]);
   if('historicalDiary'in original){
    const evidence=readHistoricalDiaryEvidence(original.historicalDiary,original.input.fields);
    if(diarySourceDigest(evidence.namespace,evidence.source)!==evidence.sourceDigest)return null;
   }
   const originalFields=validatePersonalBody(type,null,original.input,spaceId).fields;
   const draft=validateInbox(entry.draft);if(draft.record||draft.disposition!=='reference'||type==='journal'&&(!draft.text.trim()||draft.personal&&draft.personal.type!=='journal')||type!=='journal'&&draft.personal?.type!==type)return null;if(type==='article')normalizePersonalFields(type,{title:draft.title,text:draft.text,occurredOn:draft.occurredOn,personal:draft.personal});if(type==='cooking'&&(!draft.occurredOn||draft.occurredOn.startsWith('0000-')||!storedCookingPin(cookingRecipe(draft))||!storedCookingPin(cookingRecipe(originalFields))))return null;
  }
  return type;
 }catch{return null;}
}
export function validatePersonalBody(type:PersonalType,id:string|null,input:unknown,spaceId:string):PersonalBody{
 const raw=object(input,['spaceId','confirmed','fields',...(id?['expectedRevision']:type==='todo'?['originalLine','expression']:[])]);
 if(raw.spaceId!==spaceId||raw.confirmed!==true)return fail(403,'PERSONAL_CONFIRMATION_REQUIRED','需要核对本人空间并明确确认保存。');
 const fields=normalizePersonalFields(type,raw.fields);
 return{spaceId,confirmed:true,fields,...(id?{expectedRevision:validateRevision(raw.expectedRevision)}:{}),
  ...(Object.hasOwn(raw,'originalLine')?{originalLine:validateTodoOriginalLine(raw.originalLine)}:{}),
  ...(Object.hasOwn(raw,'expression')?{expression:validateTodoExpression(raw.expression)}:{})};
}
export class PersonalService{
 readonly config:PersonalConfig;readonly requirements:RequirementsService;readonly requirementSupport:RequirementSupportService;private repository:PlatformRepository;
 constructor(repository:PlatformRepository,config:PersonalConfig,options:{currentSourceSha?:()=>string|null}={}){this.repository=repository;this.config=Object.freeze(structuredClone(config));this.requirements=new RequirementsService(repository,this.config);this.requirementSupport=new RequirementSupportService(repository,this.config,this.requirements,options);}
 private allows(type:PersonalType){return type==='article'?this.config.articleEnabled===true:type==='cooking'?this.config.cookingEnabled===true:type==='media'?this.config.mediaEnabled===true:type==='career'?this.config.careerEnabled===true:type==='portfolio'?this.config.portfolioEnabled===true:type==='calendar'?this.config.calendarEnabled===true:type==='health'?this.config.healthEnabled===true:type==='person'?this.config.peopleEnabled===true:this.config.allowedTypes.includes(type);}
 private enabled(type:PersonalType){if(!this.allows(type))fail(400,'PERSONAL_TYPE_DENIED','此本人记录类别未开放。');}
 private owner(owner:string){if(owner!==this.config.ownerId)fail(403,'OWNER_ONLY','只允许已绑定本人身份。');}
 private matches(entry:StoredEntry|null,owner:string,type?:PersonalType|'person',id?:string):entry is StoredEntry{return !!entry&&entry.ownerId===owner&&(!id||entry.id===id)&&!!personalEntryType(entry,this.config.spaceId)&&this.allows(personalEntryType(entry,this.config.spaceId)!)&&(!type||personalEntryType(entry,this.config.spaceId)===type);}
 async get(owner:string,type:PersonalType,id:string):Promise<PublicEntry>{this.owner(owner);this.enabled(type);id=validateId(id);const entry=await this.repository.get(owner,type==='todo'?'todo':'inbox',id);if(!this.matches(entry,owner,type,id))return missing();return publicEntry(entry);}
 async topicRevision(owner:string,id:string,sourceId:string,revision:number):Promise<PublicEntry>{
  id=validateId(id);sourceId=validateId(sourceId);revision=validateRevision(revision);
  const current=await this.get(owner,'topic',id);
  if(current.source.id!==sourceId||revision>current.revision)return missing();
  if(!this.repository.readRecordRevision)return fail(503,'TOPIC_REVISION_UNAVAILABLE','暂时无法核对标签原版本。');
  const original=await this.repository.readRecordRevision(owner,'inbox',id,sourceId,revision);
  if(!this.matches(original,owner,'topic',id)||original.revision!==revision||
   canonical(original.source)!==canonical(current.source))return missing();
  return publicEntry(original);
 }
 private async page(owner:string,mode:'current'|'history',limit:number,type?:PersonalType,id?:string):Promise<PersonalPage>{
  this.owner(owner);if(type&&['media','career','portfolio','cooking','article'].includes(type))this.enabled(type);if(!Number.isInteger(limit)||limit<1||limit>100)fail(400,'INVALID_LIMIT','读取上限为1至100。');
  if(!this.repository.readWindow)return fail(503,'PERSONAL_WINDOW_UNAVAILABLE','未配置有界读取，已停止。');
  const rows=await this.repository.readWindow(owner,mode,{anchor:null,after:null},limit+1);
  if(!Array.isArray(rows)||rows.length>limit+1)return fail(503,'PERSONAL_WINDOW_UNAVAILABLE','有界存储响应无效。');
  for(let i=0;i<rows.length;i++){
   const row=rows[i],entry=row.entry;
   if(!entry||entry.ownerId!==owner||row.currentKind!==entry.kind||row.currentSourceId!==entry.source.id||row.currentRevision<entry.revision||mode==='current'&&row.currentRevision!==entry.revision||JSON.stringify(row.key)!==JSON.stringify(windowKey(mode==='current'?entry.createdAt:entry.updatedAt,entry.id,mode==='current'?0:entry.revision,mode))||i>0&&compareWindowKeys(rows[i-1].key,row.key)<=0)return fail(503,'PERSONAL_WINDOW_UNAVAILABLE','有界存储响应无效。');
  }
  const scanned=rows.slice(0,limit);return{items:scanned.filter(row=>this.matches(row.entry,owner,type,id)).map(row=>publicEntry(row.entry)),truncated:rows.length>limit,scanned:scanned.length,limit,scope:'bounded-window',total:null};
 }
 async list(owner:string,type?:PersonalType,limit=50){return this.page(owner,'current',limit,type);}
 async history(owner:string,type:PersonalType,id:string,limit=50){
  const current=await this.get(owner,type,id);if(!['calendar','journal','health','person','media','career','portfolio','cooking','article'].includes(type))return this.page(owner,'history',limit,type,id);
  if(!Number.isInteger(limit)||limit<1||limit>100)fail(400,'INVALID_LIMIT','读取上限为1至100。');
  const rows=await this.repository.history(owner,'inbox',id);
  if(!Array.isArray(rows)||rows.length!==Math.min(current.revision,100)||rows[0]?.revision!==current.revision||rows.some((row,index)=>!this.matches(row,owner,type,id)||row.id!==id||row.source.id!==current.source.id||row.revision>current.revision||index>0&&rows[index-1].revision!==row.revision+1))fail(503,type==='article'?'ARTICLE_HISTORY_UNAVAILABLE':'CALENDAR_HISTORY_UNAVAILABLE',type==='article'?'文章历史读取无效。':'日程历史读取无效。');
  return{items:rows.slice(0,limit).map(publicEntry),truncated:rows.length>limit||rows.length===100&&rows.at(-1)!.revision>1,scope:'bounded-record-history' as const,scanned:rows.length,limit,total:null};
 }
 /** This exact read is internal to migration verification; ordinary history stays bounded. */
 async readImportedJournalOriginal(owner:string,spaceId:string,id:string,sourceId:string):Promise<PublicEntry|null>{
  this.owner(owner);this.enabled('journal');
  if(spaceId!==this.config.spaceId)return null;
  const current=await this.get(owner,'journal',id);
  if(current.source.id!==validateId(sourceId)||!obj(current.source.original)||!('historicalDiary'in current.source.original))return null;
  const original=await this.repository.readImportedJournalOriginal?.(owner,spaceId,id,sourceId);
  if(!original||original.revision!==1||!this.matches(original,owner,'journal',id)||original.source.id!==sourceId||
   !obj(original.source.original)||!('historicalDiary'in original.source.original))return null;
  return publicEntry(original);
 }

 async exportSnapshot(owner:string,limit=50){const [entries,history]=await Promise.all([this.page(owner,'current',limit),this.page(owner,'history',limit)]);return{format:'lifeos.personal.manual.export.v1',spaceId:this.config.spaceId,entries:entries.items,history:history.items,truncated:entries.truncated||history.truncated,windows:{entries,history},backupOrRestoreVerified:false};}
 async currentSnapshot(owner:string){this.owner(owner);if(!this.repository.readCurrentSnapshot)fail(503,'PERSONAL_SNAPSHOT_UNAVAILABLE','全量查询未配置，不能计算总数。');const rows=await this.repository.readCurrentSnapshot!(owner);if(!Array.isArray(rows)||rows.length>10000||rows.some(r=>!r||r.ownerId!==owner)||new Set(rows.map(r=>r.id)).size!==rows.length)fail(503,'PERSONAL_SNAPSHOT_UNAVAILABLE','全量查询超过安全上限或响应无效，未返回部分统计。');return rows.filter(r=>this.matches(r,owner)).map(publicEntry);}
 async overview(owner:string,today:string){if(!/^\d{4}-\d{2}-\d{2}$/.test(today)||Number.isNaN(Date.parse(today+'T00:00:00Z'))||new Date(today+'T00:00:00Z').toISOString().slice(0,10)!==today)fail(400,'INVALID_DATE','需要有效日期。');const items=await this.currentSnapshot(owner),drafts=items.filter(e=>personalEntryType(e,this.config.spaceId)==='todo').map(e=>e.draft as TodoDraft);return{items,scope:'full-current-snapshot' as const,total:items.length,truncated:false,observedAt:new Date().toISOString(),today,counts:{open:drafts.filter(d=>d.status==='open'||d.status==='in_progress').length,done:drafts.filter(d=>d.status==='done').length,cancelled:drafts.filter(d=>d.status==='cancelled').length,overdue:drafts.filter(d=>(d.status==='open'||d.status==='in_progress')&&d.dueOn&&d.dueOn<today).length},projects:items.filter(e=>personalEntryType(e,this.config.spaceId)==='project'),domains:items.filter(e=>personalEntryType(e,this.config.spaceId)==='domain')};}
 async search(owner:string,query:string,dates:PersonalSearchDateRange={},requestedPage?:string){
  if(typeof query!=='string'||query.length>240)fail(400,'INVALID_QUERY','搜索内容过长。');
  const range=readPersonalSearchDateRange(dates.from,dates.to,dates.monthDay),page=readPersonalSearchPage(requestedPage,range.monthDay),snapshot=await this.currentSnapshot(owner),q=query.trim().toLowerCase();
  // Search entered prose only: serialized schema keys, state and relation IDs are not content.
  const items=snapshot.filter(({draft})=>{
   if(!['title'in draft?draft.title:'','notes'in draft?draft.notes:'text'in draft?draft.text:''].some(text=>text.toLowerCase().includes(q)))return false;
   return !range.from&&!range.to&&!range.monthDay||matchesPersonalSearchDate(personalSearchRecordDate(draft as TodoDraft|InboxDraft).date,range);
  }).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
  const coverage={types:personalTypes.filter(type=>this.allows(type)),scanned:snapshot.length,matched:items.length};
  if(range.monthDay){
   const start=(page-1)*personalMonthDayPageSize;
   return {scope:'filtered-current-page' as const,items:items.slice(start,start+personalMonthDayPageSize),query,...range,coverage,page};
  }
  return{scope:'full-current-snapshot' as const,items,query,...range,coverage};
 }
 async referenceStates(owner:string,id:string){this.owner(owner);const entry=await this.repository.get(owner,'todo',validateId(id));if(!this.matches(entry,owner,'todo',id))return missing();return Promise.all(personalReferences(entry.draft as TodoDraft).map(async({type,link})=>{const target=await this.repository.get(owner,'inbox',link.id),allowed=this.matches(target,owner,type,link.id)&&target.source.id===link.sourceId;return{type,link,status:!allowed?'unavailable':target!.revision===link.revision?'current':'updated',current:allowed?publicEntry(target!):null};}));}
 async mutate(owner:string,type:PersonalType,id:string|null,input:unknown,key:string,guard:PersonalGuard=async()=>{},transactionGuard?:(tx:Transaction)=>Promise<void>,channel?:TodoCaptureChannel):Promise<MutationResult>{
  return this.writePersonal(owner,type,id,input,key,guard,transactionGuard,channel);
 }
 async mutateTodoWithTopicNames(owner:string,id:string|null,input:unknown,key:string,guard:PersonalGuard,
  channel:TodoCaptureChannel,transactionGuard?:(tx:Transaction)=>Promise<void>):Promise<MutationResult>{
  this.owner(owner);this.enabled('todo');this.enabled('topic');
  return this.writePersonal(owner,'todo',id,input,key,guard,transactionGuard,channel,true);
 }
 private async writePersonal(owner:string,type:PersonalType,id:string|null,input:unknown,key:string,guard:PersonalGuard,
  transactionGuard?: (tx:Transaction)=>Promise<void>,channel?:TodoCaptureChannel,resolveNames=false):Promise<MutationResult>{
  this.owner(owner);this.enabled(type);validateIdempotencyKey(key);if(id)id=validateId(id);
  const raw=structuredClone(input),kind=type==='todo'?'todo':'inbox';
  let sourceInput=raw,names:ReadonlyMap<string,string>|undefined;
  if(resolveNames){
   const {topicNames,...rest}=object(raw,['spaceId','confirmed','fields',...(id?['expectedRevision']:[]),'topicNames']);
   sourceInput=rest;
   names=confirmedTopicNames(topicNames);
  }
  const body=validatePersonalBody(type,id,sourceInput,this.config.spaceId);
  if(names&&!(body.fields as TodoDraft).personal)fail(400,'TOPIC_RELATIONS_REQUIRED','请提交当前待办的项目、领域和标签关系。');
  const digest=createHash('sha256').update(canonical({action:names?todoTopicNamesVersion:'personal-manual-v1',owner,spaceId:this.config.spaceId,type,id,raw,...(names?{channel}:{})})).digest('hex');
  await guard();
  return this.repository.transaction(owner,key,async tx=>{
   await guard();await transactionGuard?.(tx);const receipt=await tx.receipt();
   if(receipt){
    if(receipt.digest!==digest)fail(409,'COMMAND_CONFLICT','该请求标识已用于不同内容。');
    const entry=receipt.result.entry;
    const entryType=personalEntryType(entry,this.config.spaceId);
    if(entryType!==type)return missing();
    if(entryType==='todo'&&!id){
     const {channel:priorChannel}=readManualTodoSource(entry.source.original,this.config.spaceId);
     if(priorChannel&&channel!==priorChannel)fail(409,'COMMAND_CONFLICT','该请求标识已用于另一录入通道。');
    }
    return{...structuredClone(receipt.result),duplicate:true};
   }
   // The compatibility reader recovers exact receipts before closing fresh provenance requests.
   if(body.originalLine!==undefined||body.expression!==undefined)fail(409,'TODO_CAPTURE_WRITE_DISABLED','当前只支持读取与核对已保存的录入来源。');
   const spaceId=this.config.spaceId,now=new Date().toISOString();
   let draft=type==='todo'?body.fields as TodoDraft:{...body.fields,disposition:'reference'} as InboxDraft;
   const newTopics=new Map<string,{entry:StoredEntry;input:PersonalBody}>();
   const labels:TodoTopicNamesReceipt['labels']=[];
   if(names||type==='topic')await tx.lockPersonalTopicCatalog?.(spaceId);
   if(names){
    if(!tx.lockPersonalTopicCatalog||!tx.readPersonalTopicCatalog)
     return fail(503,'TOPIC_CATALOG_UNAVAILABLE','当前标签目录无法安全核对。');
    await guard();
    const catalog=await tx.readPersonalTopicCatalog(spaceId);
    if(catalog.length>10000||catalog.some(topic=>!this.matches(topic,owner,'topic')))
     return fail(503,'TOPIC_CATALOG_UNAVAILABLE','当前标签目录无法安全核对。');
    const byName=new Map<string,StoredEntry|null>();
    for(const topic of catalog){
     const name=topicNameKey((topic.draft as InboxDraft).title);
     if(names.has(name))byName.set(name,byName.has(name)?null:topic);
    }
    const relations=(draft as TodoDraft).personal!;
    const links=new Map(relations.topics.map(link=>[link.id,link]));
    for(const [name,title] of names){
     let topic=byName.get(name);
     if(topic===null)return fail(409,'TOPIC_NAME_AMBIGUOUS','有多个同名标签，请明确选择其中一个。');
     if(!topic){
      const input:PersonalBody={spaceId,confirmed:true,fields:{title,text:'',occurredOn:null,personal:{type:'topic'}}};
      const fields=validatePersonalBody('topic',null,input,spaceId).fields;
      topic=newPersonalEntry(owner,spaceId,'topic',{...fields,disposition:'reference'} as InboxDraft,input,now);
      newTopics.set(topic.id,{entry:topic,input});
     }
     const pin={id:topic.id,sourceId:topic.source.id,revision:topic.revision};
     if(!links.has(pin.id))links.set(pin.id,pin);
     labels.push({name:title,reference:pin});
    }
    draft=validateTodo({...draft,personal:{...relations,topics:[...links.values()]}});
   }
   let entry:StoredEntry;
   const references=personalReferences(draft);
   const records=await lockPersonalRecords(tx,[...(id?[{kind,id} as const]:[]),...references.filter(({link})=>!newTopics.has(link.id)).map(({link})=>({kind:'inbox' as const,id:link.id}))]);
   const old=id?records.get(JSON.stringify([kind,id]))??null:null;
   if(id){
    if(!this.matches(old,owner,type,id))return missing();
    if(old.revision!==body.expectedRevision||old.revision===2147483647)fail(409,'REVISION_CONFLICT','记录版本已变化，请重新核对。');
   }
   // A legacy full replacement must not change the kind of an existing
   // music or photography record, even with its current revision.
   const savedMediaKind=type==='media'&&old&&'personal' in old.draft?extendedMediaKind(old.draft.personal):null;
   if(savedMediaKind&&extendedMediaKind(draft.personal)!==savedMediaKind)
    fail(409,'MEDIA_KIND_CHANGED','已保存的音乐或摄影记录可以编辑内容，不能更改作品类型。');
   if(old){if(type==='cooking')checkNewCookingPin(draft,old.draft);entry={...old,draft:preserveOmittedPlanning(type,(raw as {fields:unknown}).fields,old.draft,draft),revision:old.revision+1,updatedAt:now};}
   else{if(type==='cooking')checkNewCookingPin(draft);entry=newPersonalEntry(owner,spaceId,type,draft,sourceInput,now);}
   for(const reference of references){
    const {type:targetType,link}=reference,target=newTopics.get(link.id)?.entry??records.get(JSON.stringify(['inbox',link.id]))??null;
    if(!this.matches(target,owner,targetType,link.id)||target.source.id!==link.sourceId||target.revision!==link.revision)fail(409,'REFERENCE_CONFLICT','关联记录已变化或不可访问，请重新核对。');
    if('expectedKinds'in reference&&reference.expectedKinds){
     const personal=target&&'personal'in target.draft?target.draft.personal:undefined,subtype=personal&&'type'in personal?(personal.type==='career'?personal.careerKind:personal.type==='portfolio'?personal.portfolioKind:null):null;
     if(!subtype||!(reference.expectedKinds as readonly string[]).includes(subtype))fail(409,'REFERENCE_CONFLICT','关联记录子类型不符合当前字段，请重新核对。');
    }
   }
   await guard();
   for(const topic of newTopics.values())await tx.write(topic.entry,topic.input,true);
   if(newTopics.size)await guard();
   await tx.write(entry,raw,!id);
   const result:MutationResult={entry:publicEntry(entry),duplicate:false,...(names?{topicNamesReceipt:{version:todoTopicNamesVersion,labels}}:{})};
   await tx.saveReceipt({digest,result});return result;
  });
 }
}
