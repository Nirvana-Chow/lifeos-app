import{PersonalMutationSession,makePersonalCommand,makeNamedTodoCommand,type PersonalBinding,type PersonalFetch,type PersonalCommand}from'./client.ts';
import {planningKeys} from './planning.ts';
import{personalTypes,personalReferences}from'./business.ts';
import{clonePersonalJSON,editorFromEntry,todoDraftFromEditor,type PersonalEditorFields}from'./editor.ts';
import type{PersonalType}from'./config.ts';
import{workspaceData,type WorkspaceData,type WorkspaceTask}from'./workspace-data.ts';
import type{PublicEntry}from'../platform/contracts.ts';
import{validateId}from'../platform/domain.ts';
import {taskWorkspaceOwnerRechecked} from './task-read-recovery.ts';
import {batchStatusCommandMatches,defaultTaskStatusBatchStatus,isTaskStatusBatchCommand,taskStatusBatchCommandKey,
 type BatchStatus,type BatchStatusOutcome,type BatchStatusTarget} from './task-status-batch.ts';
export type WorkspaceState={status:'unknown'|'loading';message?:string}|{status:'error'|'forbidden';message:string}|{status:'ready';data:WorkspaceData};
export type WorkspaceAccess={authenticated:boolean|null;writable:boolean|null;loginAllowed:boolean|null;allowedTypes?:readonly PersonalType[];displayName?:string|null;message?:string|null};
export type ControllerSnapshot={singleTask?:{entry:PublicEntry;spaceId:string};state:WorkspaceState;access:WorkspaceAccess;pendingTaskIds:readonly string[];mutationError:string|null;uncertain:boolean;saving:boolean;undoDeadline:number|null};
const canonical=(v:unknown):string=>JSON.stringify(v,(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))):value);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const errorCode=(v:unknown)=>obj(v)&&obj(v.error)?v.error.code:null;
function snapshotFailure(status:number,code:unknown):string|null{
 if(status===409&&code==='DATA_READER_INCOMPATIBLE')return '当前版本无法读取部分记录。请更新页面后重试。';
 if(status===503&&(code==='PERSONAL_SNAPSHOT_UNAVAILABLE'||code==='TASK_WORKSPACE_SNAPSHOT_UNAVAILABLE'))
  return '暂时无法读取完整待办列表，请重试。';
 return null;
}
const workspaceReadTimeoutMs=10_000;
const taskSnapshotTag=/^W\/"lifeos-task-v1-[A-Za-z0-9_-]{43}"$/;
type TaskSnapshotMemory={day:string;etag:string;body:Record<string,unknown>};
export class PersonalWorkspaceController{
 private value:ControllerSnapshot={state:{status:'unknown'},access:{authenticated:null,writable:null,loginAllowed:null},pendingTaskIds:[],mutationError:null,uncertain:false,saving:false,undoDeadline:null};
 private listeners=new Set<()=>void>();private generation=0;private binding:PersonalBinding|null=null;private entries:PublicEntry[]=[];private session:PersonalMutationSession|null=null;private unsubscribe?:()=>void;
 private planningReadbackRequired=false;private busy=false;private preflight:AbortController|null=null;
 private refreshRead:AbortController|null=null;
 private taskSnapshot:TaskSnapshotMemory|null=null;
 private linkedTaskId?:string;
 private undo:{id:string;revision:number;status:WorkspaceTask['status'];deadline:number}|null=null;
 private pending:{command:PersonalCommand;base:PublicEntry|null;generation:number;session:PersonalMutationSession;priorStatus?:WorkspaceTask['status']}|null=null;
 private options:{fetcher:PersonalFetch;origin:string;storage?:Pick<Storage,'getItem'|'setItem'|'removeItem'>;today:()=>string;key:()=>string;now?:()=>number;readTimeoutMs?:number;taskWorkspace?:boolean};
 constructor(options:PersonalWorkspaceController['options']){this.options=options;}
 getSnapshot=()=>this.value;
 subscribe=(listener:()=>void)=>{
  this.listeners.add(listener);
  const browser=this.options.taskWorkspace&&typeof window!=='undefined'?window:null;
  if(this.listeners.size===1)browser?.addEventListener(taskWorkspaceOwnerRechecked,this.recoverRead);
  return()=>{
   this.listeners.delete(listener);
   if(this.listeners.size===0)browser?.removeEventListener(taskWorkspaceOwnerRechecked,this.recoverRead);
  };
 };
 private recoverRead=()=>{
  const {state,saving,uncertain}=this.value;
  if(saving||uncertain||state.status==='forbidden')return;
  void this.refresh(this.linkedTaskId);
 };
 private emit(patch:Partial<ControllerSnapshot>){this.value={...this.value,...patch};this.listeners.forEach(f=>f());}
 private clear(){this.preflight?.abort();this.preflight=null;this.clearUndo();this.pending=null;this.busy=false;this.binding=null;this.entries=[];this.unsubscribe?.();this.unsubscribe=undefined;this.session?.invalidateBinding();this.session=null;this.emit({singleTask:undefined,pendingTaskIds:[],mutationError:null,uncertain:false,saving:false});}
 suspend(){this.taskSnapshot=null;this.suspendForBackground();}
 // Backgrounding conceals all actionable data. The held read can only be displayed after server revalidation.
 suspendForBackground(){++this.generation;this.refreshRead?.abort();this.clear();this.emit({state:{status:'unknown'},access:{authenticated:null,writable:null,loginAllowed:null},pendingTaskIds:[],mutationError:null,uncertain:false,saving:false});}
 private async json(path:string,signal?:AbortSignal,etag?:string){
  const read=async()=>{
   const response=await this.options.fetcher(path,{credentials:'same-origin',cache:'no-store',...(signal?{signal}:{}),...(etag?{headers:{'If-None-Match':etag}}:{})});
   if(response.status===304)return{response,body:null};
   const body:unknown=await response.json().catch(error=>{if(response.ok)throw error;return null;});
   return{response,body};
  };
  if(!signal)return read();if(signal.aborted)throw signal.reason;
  // Settle the caller even if a transport/body ignores abort; generation still fences late results.
  let onAbort!:()=>void;const cancelled=new Promise<never>((_,reject)=>{onAbort=()=>reject(signal.reason);signal.addEventListener('abort',onAbort,{once:true});});
  try{return await Promise.race([read(),cancelled]);}finally{signal.removeEventListener('abort',onAbort);}
 }
 refreshPageRead(linkedTaskId?:string){
  // Retry and foreground resume can arrive while the same page read is loading.
  if(this.value.state.status==='loading'&&this.refreshRead&&!this.refreshRead.signal.aborted&&this.linkedTaskId===linkedTaskId)return;
  void this.refresh(linkedTaskId);
 }
 async refresh(linkedTaskId?:string){
  if(this.value.saving)return;
  this.linkedTaskId=linkedTaskId;
  this.clearUndo();this.pending=null;const token=++this.generation;this.entries=[];
  this.refreshRead?.abort();
  const read=new AbortController();
  this.refreshRead=read;
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;read.abort();},this.options.readTimeoutMs??workspaceReadTimeoutMs);
  this.emit({singleTask:undefined,state:{status:'loading'},access:{authenticated:null,writable:null,loginAllowed:null}});
  const availability=this.json('/api/platform/personal/availability',read.signal).then(({response,body})=>
   response.ok&&obj(body)&&body.configured===true&&body.loginAllowed===true&&
   (body.https===true&&this.options.origin.startsWith('https://')||
    body.transport==='ssh-loopback'&&this.options.origin===body.origin&&new URL(this.options.origin).hostname==='127.0.0.1'),
  ).catch(()=>false);
  void availability.then(loginAllowed=>{
   if(token===this.generation)this.emit({access:{...this.value.access,loginAllowed}});
  });
  const unavailable=(message:string,status?:number)=>{
   this.taskSnapshot=null;
   this.clear();
   this.emit({state:{status:status===401||status===403?'forbidden':'error',message},
    access:{authenticated:status===401||status===403?false:null,writable:false,loginAllowed:this.value.access.loginAllowed}});
  };
  let failure='未能读取本人空间状态，请重试。';
  try{
   const taskWorkspace=this.options.taskWorkspace===true;
   const requestedDay=taskWorkspace?this.options.today():null;
   const remembered=this.taskSnapshot?.day===requestedDay?this.taskSnapshot:null;
   const bundled=requestedDay!==null?await this.json('/api/platform/personal/todo/workspace-snapshot?today='+encodeURIComponent(requestedDay)+'&include=access',read.signal,remembered?.etag):undefined;
   if(token!==this.generation)return;
   const revalidated=bundled?.response.status===304;
   const etag=bundled?.response.headers.get('etag');
   const observedAt=revalidated?bundled.response.headers.get('x-lifeos-snapshot-observed-at'):null;
   let bundledBody=bundled?.body;
   if(revalidated){
    if(!remembered||etag!==remembered.etag||!observedAt||!Number.isFinite(Date.parse(observedAt)))throw Error('Unverified task snapshot');
    bundledBody={...remembered.body,observedAt};
   }
   const recoverable=bundled?snapshotFailure(bundled.response.status,errorCode(bundled.body)):null;
   if(recoverable&&!linkedTaskId){unavailable(recoverable);return;}
   // The linked-record recovery needs a fresh binding when the complete list could not be read.
   const {response,body:status}=!bundled||recoverable
    ?await this.json('/api/platform/personal/status',read.signal)
    :bundled.response.ok||revalidated?{response:bundled.response,body:obj(bundledBody)?bundledBody.access:null}:bundled;
   if(token!==this.generation)return;
   if(!response.ok&&!revalidated){
    const code=errorCode(status);
    if(bundled&&code==='PERSONAL_TYPE_DENIED'){unavailable('当前访问范围未确认包含待办。');return;}
    unavailable(response.status===401?'请登录本人账号。':response.status===403?'当前账号没有访问本人空间的权限。':
     code==='AUTH_UNAVAILABLE'?'身份服务暂不可用，请重试。':
     code==='PLATFORM_UNAVAILABLE'?'本人空间服务暂不可用，请稍后重试。':failure,response.status);
    return;
   }
   if(!obj(status)||status.scope!=='personal-manual-candidate'||typeof status.ownerId!=='string'||typeof status.spaceId!=='string'){
    unavailable('本人身份无法核实，请重试。');return;
   }
   if(status.storageVerified!==true){unavailable('本人空间存储尚未核验，暂无法读取待办。');return;}
   if(!Array.isArray(status.allowedTypes)||!status.allowedTypes.every(type=>typeof type==='string'&&personalTypes.includes(type as PersonalType))||!status.allowedTypes.includes('todo')){
    unavailable('当前访问范围未确认包含待办。');return;
   }
   const next={ownerId:status.ownerId,spaceId:status.spaceId};
   if(this.binding&&(this.binding.ownerId!==next.ownerId||this.binding.spaceId!==next.spaceId)){
    unavailable('本人身份或空间发生变化，请重新读取。');return;
   }
   this.binding=next;
   if(!this.session){
    const session=new PersonalMutationSession({binding:next,fetcher:this.options.fetcher,storage:this.options.storage,onAuthorizationLost:()=>this.suspend(),assertBinding:()=>this.binding?.ownerId===next.ownerId&&this.binding?.spaceId===next.spaceId});
    this.session=session;this.unsubscribe=session.subscribe(()=>this.readMutation());
   }
   this.emit({access:{authenticated:true,writable:status.writable===true,loginAllowed:this.value.access.loginAllowed,allowedTypes:[...status.allowedTypes] as PersonalType[],displayName:'本人空间'}});this.readMutation();
   failure='待办数据未能读取，请重试。';
   const today=requestedDay??this.options.today();
   const v=bundled??await this.json('/api/platform/personal/overview?today='+encodeURIComponent(today),read.signal);
   if(token!==this.generation)return;
   if(!v.response.ok&&!revalidated){
    const message=snapshotFailure(v.response.status,errorCode(v.body));
    if(message){
     unavailable(message);
     if(linkedTaskId)await this.readLinkedTask(linkedTaskId,next.spaceId,today,token,message,read.signal);
     return;
    }
    unavailable(v.response.status===401?'登录已失效，请重新登录。':v.response.status===403?'当前账号没有读取待办的权限。':failure,v.response.status);return;
   }
   failure='待办快照未能核验，请重新读取。';
   const body=bundled?bundledBody:v.body;
   const checked=workspaceData(body,next.spaceId,today,taskWorkspace?'task-workspace-current-snapshot':'full-current-snapshot');
   this.taskSnapshot=requestedDay!==null&&etag&&taskSnapshotTag.test(etag)&&obj(body)?{day:requestedDay,etag,body}:null;
   this.entries=checked.entries;this.planningReadbackRequired=false;this.emit({state:{status:'ready',data:checked.data}});
  }catch{if(token===this.generation)unavailable(timedOut?'本人空间读取超时，请重试。':failure);}
  finally{
   // Availability can finish after the rows. Let it finish within the same budget.
   void availability.then(()=>{
    clearTimeout(timer);
    if(this.refreshRead===read)this.refreshRead=null;
   });
  }
 }
 /** A single explicit link can be read independently of a failed list. It grants no write binding. */
 private async readLinkedTask(linkedTaskId:string,spaceId:string,today:string,token:number,listMessage:string,signal:AbortSignal){
  try{
   const id=validateId(linkedTaskId);
   const {response,body}=await this.json('/api/platform/personal/todo/'+id,signal);
   if(token!==this.generation)return;
   if(response.status===401||response.status===403){
    this.emit({state:{status:'forbidden',message:response.status===401?'登录已失效，请重新登录。':'当前账号无法读取这条待办。'},
     access:{...this.value.access,authenticated:false}});
    return;
   }
   if(response.status===404){
    this.emit({state:{status:'error',message:'这条待办不存在或当前无法访问。'}});
    return;
   }
   if(!response.ok||!obj(body)||!obj(body.entry)||body.entry.id!==id)throw Error();
   const checked=workspaceData({scope:'full-current-snapshot',truncated:false,total:1,items:[body.entry],today,observedAt:body.entry.updatedAt},spaceId,today);
   if(checked.data.tasks.length!==1)throw Error();
   this.emit({singleTask:{entry:checked.entries[0],spaceId}});
  }catch{
   if(token===this.generation)this.emit({state:{status:'error',message:listMessage+' 这条待办也未能读取。'}});
  }
 }
 private readMutation(){const state=this.session?.getSnapshot();this.emit({pendingTaskIds:state?.pending?.id?[state.pending.id]:[],mutationError:state?.error||null,uncertain:state?.phase==='uncertain',saving:this.busy||state?.phase==='saving'});}
 private clearUndo(){this.undo=null;this.emit({undoDeadline:null});}
 private now(){return(this.options.now??Date.now)();}
 /** Internal editor memory scope; never rendered or persisted as a draft. */
 getEditorBinding():PersonalBinding|null{return this.value.state.status==='ready'&&this.binding?{...this.binding}:null;}
 getSpaceId():string|null{return this.value.state.status==='ready'?this.binding?.spaceId??null:null;}
 getTaskEntry(task:Pick<WorkspaceTask,'id'|'revision'>):PublicEntry|null{
  if(this.value.state.status!=='ready')return null;const e=this.entries.find(e=>e.id===task.id&&e.kind==='todo'&&e.revision===task.revision);return e?clonePersonalJSON(e):null;
 }
 getClassificationEntries():readonly PublicEntry[]|null{
  return !this.options.taskWorkspace&&this.value.state.status==='ready'&&this.value.state.data.coverage==='complete'?this.entries:null;
 }
 getRelationOptions():Record<string,PublicEntry[]>{
  const result:Record<string,PublicEntry[]>={domain:[],project:[],topic:[]};if(this.value.state.status!=='ready'||!this.binding)return result;
  for(const e of this.entries){const type=editorFromEntry(e,this.binding.spaceId).type;if(type in result)result[type].push(clonePersonalJSON(e));}return result;
 }
 private async applyReceipt(context:NonNullable<PersonalWorkspaceController['pending']>):Promise<PublicEntry|null>{
  if(context.generation!==this.generation||context.session!==this.session||!this.binding||this.value.state.status!=='ready')return null;
  const state=context.session.getSnapshot(),saved=state.saved;if(state.phase!=='saved'||!saved)return null;
  const command=context.command,current=this.entries.find(e=>e.id===saved.id);
  if(command.id&&(saved.id!==command.id||saved.revision!==command.body.expectedRevision!+1))throw Error('保存回执的记录或版本不符，请重新读取核对。');
  const baseline=context.base??current;
  if(baseline&&(saved.kind!==baseline.kind||canonical(saved.source)!==canonical(baseline.source)))throw Error('保存回执的来源或版本不符，请重新读取核对。');
  let observed=saved;
  if(isTaskStatusBatchCommand(command)||command.body.topicNames){
   if(!state.observed)throw Error('待办回读未确认。');
   observed=state.observed;
  }else if(command.id&&'status'in saved.draft&&planningKeys.some(key=>Object.hasOwn(saved.draft,key)||baseline&&Object.hasOwn(baseline.draft,key))){
   this.planningReadbackRequired=true;
   try{
    const result=await this.json('/api/platform/personal/todo/'+saved.id,this.preflight?.signal);
    if(context.generation!==this.generation||context.session!==this.session||!this.binding||this.value.state.status!=='ready')return null;
    if(!result.response.ok||!obj(result.body)||!obj(result.body.entry))throw Error();
    observed=result.body.entry as PublicEntry;
    if(observed.id!==saved.id||observed.kind!==saved.kind||observed.revision<saved.revision||canonical(observed.source)!==canonical(saved.source)||observed.revision===saved.revision&&canonical(observed)!==canonical(saved)||editorFromEntry(observed,this.binding.spaceId).type!=='todo')throw Error();
    workspaceData({scope:'full-current-snapshot',truncated:false,total:1,items:[observed],today:this.value.state.data.today,observedAt:this.value.state.data.asOf},this.binding.spaceId,this.value.state.data.today);
   }catch{
    if(context.generation!==this.generation||context.session!==this.session)return null;
    this.planningReadbackRequired=true;throw Error('保存已有服务器回执，但排期逐条回读未确认，请重新读取后再操作。');
   }
  }
  // Confirming an original operation is independent of installing its old revision.
  // A newer authoritative snapshot stays intact even after the original key resolves.
  if(current&&current.revision>saved.revision||command.id&&!current){this.pending=null;return clonePersonalJSON(saved);}
  const already=current&&(canonical(current)===canonical(observed)||
   (isTaskStatusBatchCommand(command)||command.body.topicNames)&&canonical(current)===canonical(saved));
  if(current&&!already&&(!command.id||current.revision!==command.body.expectedRevision))throw Error('本地版本或内容已变化，请重新读取核对。');
  const entries=this.entries.map(e=>e.id===saved.id?clonePersonalJSON(observed):e);if(!current)entries.push(clonePersonalJSON(observed));
  for(const topic of state.observedTopics??[]){
   const index=entries.findIndex(entry=>entry.id===topic.id);
   if(index===-1)entries.push(clonePersonalJSON(topic));
   else if(entries[index].revision<topic.revision)entries[index]=clonePersonalJSON(topic);
  }
  const data=this.value.state.data,checked=workspaceData({items:entries,total:entries.length,scope:'full-current-snapshot',truncated:false,today:data.today,observedAt:data.asOf},this.binding.spaceId,data.today);
  this.entries=checked.entries;this.planningReadbackRequired=false;
  if(context.priorStatus!==undefined&&observed.revision===saved.revision){this.undo={id:saved.id,revision:saved.revision,status:context.priorStatus,deadline:this.now()+10000};}
  this.emit({state:{status:'ready',data:checked.data},undoDeadline:this.undo?.deadline??null});this.pending=null;return clonePersonalJSON(saved);
 }
 matchesPendingBatchCommand(command:unknown):boolean{const state=this.session?.getSnapshot();if(state?.phase==='uncertain'&&!state.pending)return false;return !state?.pending||canonical(state.pending)===canonical(command);}
 async saveBatchTask(command:PersonalCommand):Promise<PublicEntry|null>{
  if(!this.binding||command.ownerId!==this.binding.ownerId||command.spaceId!==this.binding.spaceId||command.type!=='todo'||command.id!==null)return null;
  if(this.value.uncertain){const pending=this.session?.getSnapshot().pending;if(!pending||canonical(pending)!==canonical(command))return null;const token=this.generation,preflight=new AbortController();this.preflight=preflight;try{const check=await this.json('/api/platform/personal/status',preflight.signal);if(token!==this.generation)return null;if(!check.response.ok||!obj(check.body)||check.body.scope!=='personal-manual-candidate'||check.body.ownerId!==this.binding?.ownerId||check.body.spaceId!==this.binding?.spaceId||check.body.storageVerified!==true||check.body.writable!==true||!Array.isArray(check.body.allowedTypes)||!check.body.allowedTypes.includes('todo')){this.suspend();return null;}}catch{return null;}finally{if(this.preflight===preflight)this.preflight=null;}return this.retry(true);}
  const fields=command.body.fields;
  if(!('title'in fields)||!('notes'in fields))return null;
  return this.save(null,{title:fields.title,text:fields.notes,date:'',status:'open'},undefined,command);
 }
 describeBatchStatus(task:Pick<WorkspaceTask,'id'|'revision'>,status:BatchStatus=defaultTaskStatusBatchStatus):BatchStatusTarget|null{
  const entry=this.getTaskEntry(task);
  if(!entry||!this.value.access.writable||!('status'in entry.draft)||entry.draft.status===status)return null;
  return {id:entry.id,sourceId:entry.source.id,revision:entry.revision,title:entry.draft.title};
 }
 prepareBatchStatus(target:BatchStatusTarget,status:BatchStatus=defaultTaskStatusBatchStatus):PersonalCommand|null{
  const entry=this.getTaskEntry(target),binding=this.binding;
  if(!entry||!binding||entry.source.id!==target.sourceId||!this.describeBatchStatus(target,status))return null;
  return this.batchStatusCommand(entry,binding,taskStatusBatchCommandKey(this.options.key()),status);
 }
 private batchStatusCommand(entry:PublicEntry,binding:PersonalBinding,key:string,status:BatchStatus){
  const fields=editorFromEntry(entry,binding.spaceId).fields;
  return makePersonalCommand(binding,'todo',entry.id,todoDraftFromEditor({...fields,status}),key,true,entry.revision);
 }
 hasPendingBatchStatus():boolean{
  const pending=this.session?.getSnapshot().pending;
  return !!pending&&isTaskStatusBatchCommand(pending);
 }
 async saveBatchStatus(target:BatchStatusTarget,command:PersonalCommand,recovery:boolean,status:BatchStatus=defaultTaskStatusBatchStatus):Promise<BatchStatusOutcome>{
  const binding=this.binding,session=this.session;
  if(!binding||!session||!this.options.storage||this.busy||this.planningReadbackRequired||this.value.state.status!=='ready'||
   !this.value.access.writable||!this.value.access.allowedTypes?.includes('todo')||!batchStatusCommandMatches(command,target,binding,status))return 'unknown';
  const {pending,phase}=session.getSnapshot();
  if(phase==='saving'||(phase==='uncertain'&&(!recovery||!pending||canonical(pending)!==canonical(command))))return 'unknown';
  const entry=this.entries.find(entry=>entry.id===target.id&&entry.kind==='todo');
  if(!entry||entry.source.id!==target.sourceId||entry.revision<target.revision||(!recovery&&entry.revision!==target.revision)||
   (entry.revision===target.revision&&canonical(this.batchStatusCommand(entry,binding,command.key,status))!==canonical(command)))
   return phase==='uncertain'?'unknown':'conflict';
  this.busy=true;this.clearUndo();this.emit({saving:true,pendingTaskIds:[target.id],mutationError:null});
  const token=this.generation,preflight=new AbortController();this.preflight=preflight;
  try{
   const check=await this.json('/api/platform/personal/status',preflight.signal);
   if(token!==this.generation||session!==this.session)return 'unknown';
   if(!check.response.ok||!obj(check.body)||check.body.scope!=='personal-manual-candidate'||check.body.ownerId!==binding.ownerId||
    check.body.spaceId!==binding.spaceId||check.body.storageVerified!==true||check.body.writable!==true||
    !Array.isArray(check.body.allowedTypes)||!check.body.allowedTypes.includes('todo')){this.suspend();return 'unknown';}
   const context={command,base:entry,generation:token,session};this.pending=context;
   if(phase==='uncertain')await session.retry(true);else await session.submit(command,true);
   if(token!==this.generation||session!==this.session)return 'unknown';
   const result=session.getSnapshot();
   if(result.phase==='rejected')return 'conflict';
   return await this.applyReceipt(context)?'verified':'unknown';
  }catch{return 'unknown';}
  finally{
   if(this.preflight===preflight)this.preflight=null;
   if(session===this.session&&token===this.generation){this.busy=false;this.readMutation();}
  }
 }
 async saveTask(task:Pick<WorkspaceTask,'id'|'revision'>|null,fields:PersonalEditorFields,topicNames?:readonly string[]):Promise<PublicEntry|null>{
  const entry=task?this.getTaskEntry(task):null,previous=entry&&this.binding?editorFromEntry(entry,this.binding.spaceId).fields:null;
  const priorStatus=previous&&previous.status!==fields.status&&canonical({...previous,status:fields.status})===canonical(fields)?previous.status:undefined;
  return this.save(task,fields,topicNames?.length?undefined:priorStatus,undefined,topicNames);
 }
 private async save(task:Pick<WorkspaceTask,'id'|'revision'>|null,fields:PersonalEditorFields,priorStatus?:WorkspaceTask['status'],batchCommand?:PersonalCommand,topicNames?:readonly string[]):Promise<PublicEntry|null>{
  if(this.planningReadbackRequired){this.emit({mutationError:'排期回读尚未确认，请先重新读取当前记录。'});return null;}
  if(this.busy||this.value.saving||this.value.uncertain||this.value.state.status!=='ready'||!this.value.access.writable||!this.value.access.allowedTypes?.includes('todo')||!this.binding||!this.session)return null;
  const entry=task?this.getTaskEntry(task):null;if(task&&!entry){this.emit({mutationError:'记录不存在或版本已变化，请重新读取后再操作。'});return null;}
  this.busy=true;this.clearUndo();this.emit({saving:true,pendingTaskIds:task?[task.id]:[],mutationError:null});const binding=this.binding,session=this.session,token=this.generation,preflight=new AbortController();this.preflight=preflight;
  try{
   const draft=todoDraftFromEditor(fields);
   for(const {type,link} of personalReferences(draft)){const target=this.entries.find(e=>e.id===link.id);if(!target||target.source.id!==link.sourceId||target.revision!==link.revision||editorFromEntry(target,binding.spaceId).type!==type)throw Error('关联记录或版本已变化，请重新选择后保存。');}
   const check=await this.json('/api/platform/personal/status',preflight.signal);if(token!==this.generation||session!==this.session)return null;
   if(!check.response.ok||!obj(check.body)||check.body.scope!=='personal-manual-candidate'||check.body.ownerId!==binding.ownerId||check.body.spaceId!==binding.spaceId||check.body.storageVerified!==true||check.body.writable!==true||!Array.isArray(check.body.allowedTypes)||!check.body.allowedTypes.includes('todo')){this.suspend();this.emit({state:{status:'forbidden',message:'会话或写入权限已变化，请重新登录核对。'}});return null;}
   if(topicNames?.length&&!check.body.allowedTypes.includes('topic'))throw Error('当前未获准新建标签，请重新核对。');
   const command=topicNames?.length
    ?makeNamedTodoCommand(binding,task?.id??null,{...draft,personal:draft.personal??{domain:null,project:null,topics:[]}},topicNames,this.options.key(),task?.revision)
    :makePersonalCommand(binding,'todo',task?.id??null,draft,batchCommand?.key??this.options.key(),true,task?.revision);
   if(batchCommand&&canonical(command)!==canonical(batchCommand))throw Error('保留的行请求内容不符，未发送。');
   this.pending={command,base:entry,generation:token,session,...(priorStatus!==undefined?{priorStatus}:{})};await session.submit(command,command.id===null);return await this.applyReceipt(this.pending??{command,base:entry,generation:token,session});
  }catch(error){if(token===this.generation)this.emit({mutationError:error instanceof Error?error.message:'操作未确认，请重新读取核对。'});return null;}
  finally{if(this.preflight===preflight)this.preflight=null;if(session===this.session&&token===this.generation)this.busy=false;if(session===this.session&&token===this.generation&&this.value.saving&&session.getSnapshot().phase!=='saving'){const state=session.getSnapshot();if(state.phase==='idle'||state.phase==='saved')this.emit({saving:false,pendingTaskIds:[]});else this.readMutation();}}
 }
 async setTaskStatus(task:Pick<WorkspaceTask,'id'|'revision'>,status:WorkspaceTask['status']){
  const entry=this.getTaskEntry(task);if(!entry){this.emit({mutationError:'版本已变化，请刷新后再操作。'});return;}
  const fields=editorFromEntry(entry,this.binding!.spaceId).fields;if(fields.status===status)return;await this.save(task,{...fields,status},fields.status);
 }
 async undoTaskStatus():Promise<void>{
  const undo=this.undo;if(!undo)return;if(this.now()>=undo.deadline){this.clearUndo();return;}
  const entry=this.getTaskEntry(undo);if(!entry){this.clearUndo();this.emit({mutationError:'记录已变化，无法撤销旧操作。'});return;}
  const fields=editorFromEntry(entry,this.binding!.spaceId).fields;await this.save(undo,{...fields,status:undo.status});
 }
 async retry(verifyReadback=false):Promise<PublicEntry|null>{
  const session=this.session;if(!session||!this.binding||this.value.state.status!=='ready'||this.value.saving||this.busy)return null;
  const command=session.getSnapshot().pending;if(!command||isTaskStatusBatchCommand(command))return null;
  const current=command.id?this.entries.find(e=>e.id===command.id)??null:null;
  const context=this.pending?{...this.pending,generation:this.generation}:{command,base:current,generation:this.generation,session};
  // Retry preserves the original command and key; it never creates a second mutation.
  let failure:string|null=null;
  try{this.busy=true;await session.retry(verifyReadback||command.type==='todo'&&command.id===null);return await this.applyReceipt(context);}catch(error){failure=error instanceof Error?error.message:'回执无法核对。';return null;}finally{if(session===this.session){this.busy=false;this.readMutation();if(failure)this.emit({mutationError:failure});}}
 }
 cancel(){++this.generation;this.preflight?.abort();this.preflight=null;this.busy=false;this.clearUndo();this.session?.cancel();this.readMutation();}
 async logout(){
  this.suspend();
  try{
   const response=await this.options.fetcher('/api/platform/auth/sign-out',{
    method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}',
   });
   if(!response.ok)throw Error();
   this.emit({state:{status:'forbidden',message:'已退出。'},access:{authenticated:false,writable:false,loginAllowed:true}});
   return true;
  }catch{
   this.emit({state:{status:'error',message:'退出结果未确认，请重试退出。'}});
   return false;
  }
 }
}
