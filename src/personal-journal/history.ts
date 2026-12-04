import {memoTopicNames} from './memo-topics.ts';
import type {PublicEntry} from '../platform/contracts.ts';
import {validateId} from '../platform/domain.ts';
import {normalizePersonalFields} from '../personal-candidate/business.ts';
import {ownerRecord,recordFields,type RecordFields} from '../personal-candidate/record-model.ts';
import type {SimilarDayInput,SimilarDayRecord} from './similar-days.ts';

export type JournalBinding={ownerId:string;spaceId:string};
export type JournalReference={id:string;sourceId:string;revision:number};
export type JournalHistoryRow=RecordFields&JournalReference&{href:string};
export type JournalTagGroup=JournalReference&{title:string;rows:JournalHistoryRow[]};
export type JournalHistory=ReturnType<typeof projectJournalHistory>;
type Fetcher=(input:RequestInfo|URL,init?:RequestInit)=>Promise<Response>;
const base='/api/platform/personal/';
const invalid=():never=>{throw Error('日记读取未能完整核对，请重新读取。');};
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const bindingKey=(binding:JournalBinding)=>JSON.stringify([binding.ownerId,binding.spaceId]);
export class JournalAccessError extends Error {
 readonly kind:'binding-invalid'|'topic-denied'|'topic-stale';
 constructor(kind:JournalAccessError['kind'],message:string){
  super(message);
  this.kind=kind;
 }
}

/** Server snapshot time is the only clock. Recorded pure dates are never converted between zones. */
export function beijingJournalDate(observedAt:string):string {
 if(typeof observedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt))return invalid();
 const date=new Date(observedAt);if(!Number.isFinite(date.getTime())||date.toISOString()!==observedAt)return invalid();
 return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
export function journalRecordHref(id:string):string{return '/personal/journal?record='+validateId(id);}
export function projectJournalHistory(entries:PublicEntry[],observedAt:string){
 const rows:JournalHistoryRow[]=entries.toSorted((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).map(entry=>({id:entry.id,sourceId:entry.source.id,revision:entry.revision,...recordFields(entry,'journal'),href:journalRecordHref(entry.id)}));
 return historyOf(rows,observedAt);
}
function historyOf(rows:JournalHistoryRow[],observedAt:string){
 const today=beijingJournalDate(observedAt);
 const dates=rows.map(row=>row.occurredOn).filter((date):date is string=>date!==null).sort();
 return {today,observedAt,rows,matches:rows.filter(row=>row.occurredOn!==null&&row.occurredOn.slice(0,4)<today.slice(0,4)&&row.occurredOn.slice(5)===today.slice(5)).sort((a,b)=>b.occurredOn!.localeCompare(a.occurredOn!)||b.id.localeCompare(a.id)),coverage:{count:rows.length,dated:dates.length,undated:rows.length-dates.length,from:dates[0]??null,to:dates.at(-1)??null,historicalCompleteness:'unknown' as const}};
}
async function read(fetcher:Fetcher,path:string,signal?:AbortSignal):Promise<Record<string,unknown>> {
 const response=await fetcher(base+path,{credentials:'same-origin',cache:'no-store',signal});
 if(!response.ok){
  const message=response.status===401?'请登录后重新读取日记。':'日记暂时无法读取，请稍后重试。';
  if(path==='status'&&(response.status===401||response.status===403))throw new JournalAccessError('binding-invalid',message);
  throw Error(message);
 }
 const value:unknown=await response.json();if(!record(value))return invalid();return value;
}
async function journalAccess(fetcher:Fetcher,signal?:AbortSignal){
 const value=await read(fetcher,'status',signal);
 if(typeof value.ownerId!=='string'||!value.ownerId||typeof value.spaceId!=='string'||!value.spaceId||value.storageVerified!==true||!Array.isArray(value.allowedTypes)||!value.allowedTypes.includes('journal'))throw new JournalAccessError('binding-invalid','本人日记空间尚未开放。');
 return {binding:{ownerId:value.ownerId,spaceId:value.spaceId},canReadTopics:value.allowedTypes.includes('topic'),writable:value.writable===true};
}
export type JournalAccess={canReadTopics:boolean;writable:boolean};
type JournalAccessObserver=(access:JournalAccess)=>void;
export async function verifyJournalAccess(fetcher:Fetcher,expected:JournalBinding,signal?:AbortSignal){
 const {binding,...access}=await journalAccess(fetcher,signal);
 if(bindingKey(binding)!==bindingKey(expected))throw new JournalAccessError('binding-invalid','本人空间已变化，请重新读取。');
 return access;
}
async function readJournalTopicSnapshot(fetcher:Fetcher,spaceId:string,signal?:AbortSignal){
 const value=await read(fetcher,'topic/snapshot',signal);
 if(value.scope!=='full-current-snapshot'||value.truncated!==false||!Array.isArray(value.items)||
  value.items.length>10000||value.total!==value.items.length)return invalid();
 const checked=value.items.map(entry=>ownerRecord(entry,'topic',spaceId));
 if(new Set(checked.map(entry=>entry.id)).size!==checked.length)return invalid();
 return checked;
}
const topicMatches=(topic:PublicEntry|undefined,pin:JournalReference)=>topic?.id===pin.id&&topic.source.id===pin.sourceId&&topic.revision===pin.revision;
export async function rereadJournalTags(fetcher:Fetcher,expected:JournalBinding,groups:JournalTagGroup[],signal?:AbortSignal,onAccess?:JournalAccessObserver){
 async function canReadTopics(){
  const access=await verifyJournalAccess(fetcher,expected,signal);
  onAccess?.(access);
  return access.canReadTopics;
 }
 if(!await canReadTopics())return null;
 if(!groups.length)return groups;
 const latest=await readJournalTopicSnapshot(fetcher,expected.spaceId,signal);
 if(!await canReadTopics())return null;
 const topics=new Map(latest.map(topic=>[topic.id,topic]));
 return groups.filter(group=>topicMatches(topics.get(group.id),group));
}
const pins=(row:JournalHistoryRow)=>row.personal?.type==='journal'?row.personal.links.topics:[];
const memoNames=new Set<string>(memoTopicNames);
function recordSources(history:JournalHistory,topics:PublicEntry[],collectSimilarDays:boolean){
 const byId=new Map(topics.map(topic=>[topic.id,topic]));
 const tags=new Map<string,JournalTagGroup>();
 const diary:JournalHistoryRow[]=[],memos:JournalHistoryRow[]=[],unclassified:JournalHistoryRow[]=[];
 const matchRecords:SimilarDayRecord[]=[];
 const uncheckedDates=new Set<string>();
 for(const row of history.rows){
  let memo=false,unknown=false;
  const matchTopics:SimilarDayRecord['topics']=[];
  for(const pin of pins(row)){
   const topic=byId.get(pin.id);
   if(!topic||topic.source.id!==pin.sourceId||topic.revision!==pin.revision){unknown=true;continue;}
   const title=recordFields(topic,'topic').title;
   const group=tags.get(topic.id);
   if(group)group.rows.push(row);
   else tags.set(topic.id,{...pin,title,rows:[row]});
   if(memoNames.has(title))memo=true;
   else if(collectSimilarDays)matchTopics.push({id:topic.id,title});
  }
  (memo?memos:unknown?unclassified:diary).push(row);
  const {id,sourceId,revision,title,occurredOn}=row;
  if(!collectSimilarDays||occurredOn===null||occurredOn<'0001-01-01'||occurredOn>history.today)continue;
  if(unknown){
   uncheckedDates.add(occurredOn);
   continue;
  }
  if(!matchTopics.length)continue;
  const href='/personal/activity/source?'+new URLSearchParams({record:id,source:sourceId,revision:String(revision),date:occurredOn});
  matchRecords.push({id,sourceId,revision,title,href,date:occurredOn,source:memo?'memos':'diary',topics:matchTopics});
 }
 return {sources:{diary:historyOf(diary,history.observedAt),memos:historyOf(memos,history.observedAt),unclassified},matchRecords,uncheckedDates,
  tags:[...tags.values()].sort((a,b)=>a.title.localeCompare(b.title,'zh')||a.id.localeCompare(b.id))};
}
export async function readJournalHistory(fetcher:Fetcher=fetch,{includeRecordedTimes=false,includeSimilarDays=false}={}){
 const {binding:before,canReadTopics,writable:wasWritable}=await journalAccess(fetcher),snapshot=await read(fetcher,'journal/snapshot');
 if(snapshot.scope!=='full-current-snapshot'||snapshot.truncated!==false||!Array.isArray(snapshot.items)||snapshot.total!==snapshot.items.length||snapshot.items.length>10000||typeof snapshot.observedAt!=='string')return invalid();
 const entries=snapshot.items.map(entry=>ownerRecord(entry,'journal',before.spaceId));
 if(new Set(entries.map(entry=>entry.id)).size!==entries.length)return invalid();
 const history=projectJournalHistory(entries,snapshot.observedAt);
 let topics:PublicEntry[]|null=[];
 if(canReadTopics&&history.rows.some(row=>pins(row).length)){
  topics=null;
  try{topics=await readJournalTopicSnapshot(fetcher,before.spaceId);}
  catch{/* Records with unchecked topic pins retain an unknown category. */}
 }
 const {binding:after,canReadTopics:topicsStillAllowed,writable}=await journalAccess(fetcher);
 if(bindingKey(before)!==bindingKey(after))throw Error('本人空间已变化，请重新读取。');
 const mayMatch=canReadTopics&&topicsStillAllowed;
 const {sources,matchRecords,uncheckedDates,tags}=recordSources(history,mayMatch?topics??[]:[],includeSimilarDays&&mayMatch);
 let similarDays:SimilarDayInput|null=null;
 if(includeSimilarDays){
  if(!mayMatch)similarDays={state:'unauthorized'};
  else if(topics===null)similarDays={state:'unknown'};
  else similarDays={state:'ready',asOf:history.today,records:matchRecords,uncheckedDates};
 }
 return {binding:after,canComposeMemo:wasWritable&&writable&&mayMatch,history,sources,similarDays,tagGroups:mayMatch&&topics!==null?tags:null,
  ...(includeRecordedTimes&&{recordedAtById:new Map(entries.map(entry=>[entry.id,entry.createdAt]))}),
 };
}
export type JournalOriginal={entry:PublicEntry;current:RecordFields;original:RecordFields;history:PublicEntry[];historyTruncated:boolean;topicAccessVerified:boolean};
export async function readJournalOriginal(fetcher:Fetcher,id:string,expected:JournalBinding,reference?:JournalReference,
 {requireTopicAccess=false,topic,onAccess}: {requireTopicAccess?:boolean;topic?:JournalReference;onAccess?:JournalAccessObserver}={}):Promise<JournalOriginal>{
 async function verifyAccess(){
  const access=await verifyJournalAccess(fetcher,expected);
  onAccess?.(access);
  const {canReadTopics}=access;
  if((requireTopicAccess||topic)&&!canReadTopics)throw new JournalAccessError('topic-denied','关联主题读取权限已变化，请重新读取历史。');
  return canReadTopics;
 }
 validateId(id);const topicsBefore=await verifyAccess();
 if(topic){
  const current=await read(fetcher,'topic/'+validateId(topic.id));
  if(!topicMatches(ownerRecord(current.entry,'topic',expected.spaceId),topic))
   throw new JournalAccessError('topic-stale','标签已变化，请重新读取历史。');
 }
 const value=await read(fetcher,'journal/'+id),entry=ownerRecord(value.entry,'journal',expected.spaceId);
 if(entry.id!==id)return invalid();
 if(reference&&(reference.id!==entry.id||reference.sourceId!==entry.source.id||reference.revision!==entry.revision))throw Error('日记来源或版本已变化，请重新读取历史。');
 const versions=await read(fetcher,'journal/'+id+'/history');
 if(versions.scope!=='bounded-record-history'||typeof versions.truncated!=='boolean'||!Array.isArray(versions.items)||versions.items.length>100)return invalid();
 const history=versions.items.map(row=>ownerRecord(row,'journal',expected.spaceId));
 if(history.some((row,index)=>row.id!==id||row.source.id!==entry.source.id||row.revision>entry.revision||index>0&&row.revision>=history[index-1].revision))return invalid();
 const topicsAfter=await verifyAccess();
 const source=entry.source.original as {input:{fields:unknown}};
 return {entry,current:recordFields(entry,'journal'),original:normalizePersonalFields('journal',source.input.fields) as RecordFields,history,historyTruncated:versions.truncated,topicAccessVerified:topicsBefore&&topicsAfter};
}
