import {makePersonalCommand,type PersonalBinding,type PersonalCommand} from './client.ts';
import {object,todoStatuses,validateId,validateRevision,validateTodo,type TodoDraft} from '../platform/domain.ts';

export const taskStatusBatchLimit=20;
export const defaultTaskStatusBatchStatus='in_progress';
const batchKeyPrefix='todo-status-batch-';
export const taskStatusBatchCommandKey=(nonce:string)=>batchKeyPrefix+validateId(nonce);
export const isTaskStatusBatchCommand=(command:PersonalCommand)=>command.type==='todo'&&command.id!==null&&command.key.startsWith(batchKeyPrefix);

export type BatchStatusTarget={id:string;sourceId:string;revision:number;title:string};
export type BatchStatus=TodoDraft['status'];
export type BatchStatusOutcome='verified'|'unknown'|'conflict';
type BatchStatusRow=Readonly<BatchStatusTarget&{state:'queued'|BatchStatusOutcome;command:PersonalCommand|null}>;
type StoragePort=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Prepare=(target:BatchStatusTarget,status:BatchStatus)=>PersonalCommand|null;
type Submit=(target:BatchStatusTarget,command:PersonalCommand,recovery:boolean,status:BatchStatus)=>Promise<BatchStatusOutcome>;
export class TaskStatusBatchChanged extends Error{}

function validateTarget(value:unknown):BatchStatusTarget{
 const row=object(value,['id','sourceId','revision','title']);
 if(typeof row.title!=='string'||!row.title.trim()||row.title.length>240||row.title.includes('\0'))throw Error('批量待办标题无法核对。');
 return {id:validateId(row.id),sourceId:validateId(row.sourceId),revision:validateRevision(row.revision),title:row.title};
}

export function batchStatusCommandMatches(command:PersonalCommand,target:BatchStatusTarget,binding:PersonalBinding,status:BatchStatus):boolean{
 try{
  if(!isTaskStatusBatchCommand(command)||command.ownerId!==binding.ownerId||command.spaceId!==binding.spaceId||command.id!==target.id||
   command.body.expectedRevision!==target.revision)return false;
  const fields=validateTodo(command.body.fields);
  if(fields.status!==status||fields.title!==target.title)return false;
  const expected=makePersonalCommand(binding,'todo',target.id,fields,command.key,true,target.revision);
  return JSON.stringify(expected)===JSON.stringify(command);
 }catch{return false;}
}

/** Separate from the multiline creation draft. The controller owns all network activity. */
export class TaskStatusBatch{
 private items:readonly BatchStatusRow[]=[];
 private status:BatchStatus=defaultTaskStatusBatchStatus;
 private running=false;
 private key:string;
 private storedValue:string|null;
 private binding:PersonalBinding;
 private storage:StoragePort;
 constructor(binding:PersonalBinding,storage:StoragePort){
  this.binding=binding;this.storage=storage;
  this.key='lifeos.personal.todo-status-batch.v1:'+encodeURIComponent(binding.ownerId)+':'+encodeURIComponent(binding.spaceId);
  const stored=this.storedValue=storage.getItem(this.key);
  if(stored===null)return;
  const value:unknown=JSON.parse(stored);
  const ledger=Array.isArray(value)?{targetStatus:defaultTaskStatusBatchStatus,rows:value}:object(value,['targetStatus','rows']);
  const status=todoStatuses.find(status=>status===ledger.targetStatus);
  if(!status||!Array.isArray(ledger.rows)||ledger.rows.length>taskStatusBatchLimit)throw Error('批量状态草稿无法核对。');
  this.status=status;
  this.items=ledger.rows.map(value=>{
   const {state,command,...rest}=object(value,['id','sourceId','revision','title','state','command']);
   const target=validateTarget(rest);
   if(state!=='queued'&&state!=='unknown'&&state!=='conflict'&&state!=='verified')throw Error('批量状态草稿无法核对。');
   const request=command as PersonalCommand|null;
   if(state==='queued'&&request!==null||((state==='unknown'||state==='verified')&&!request)||request&&!batchStatusCommandMatches(request,target,binding,status))
    throw Error('保留的待办请求无法核对。');
   return {...target,state,command:request};
  });
  if(new Set(this.items.map(row=>row.id)).size!==this.items.length)throw Error('批量待办包含重复项。');
 }
 get rows(){return this.items;}
 get targetStatus(){return this.status;}
 get busy(){return this.running;}

 start(targets:readonly BatchStatusTarget[],status:BatchStatus=defaultTaskStatusBatchStatus){
  if(this.items.length||this.running)throw Error('请先处理原批次。');
  if(targets.length===0||targets.length>taskStatusBatchLimit||new Set(targets.map(target=>target.id)).size!==targets.length)
   throw Error('请选择有效且不重复的待办。');
  if(!todoStatuses.includes(status))throw Error('待办状态无效。');
  this.keep(targets.map(target=>({...validateTarget(target),state:'queued',command:null})),status);
 }
 clear(){
  if(this.running||this.items.some(row=>row.state==='unknown'))throw Error('请先核对原请求。');
  this.assertCurrent();
  this.storage.removeItem(this.key);
  if(this.storage.getItem(this.key)!==null)throw Error('无法清除已保留的批次。');
  this.storedValue=null;
  this.items=[];
  this.status=defaultTaskStatusBatchStatus;
 }
 private assertCurrent(){
  if(this.storage.getItem(this.key)!==this.storedValue)throw new TaskStatusBatchChanged('批次已变化，请重新核对。');
 }
 private keep(rows:readonly BatchStatusRow[],status:BatchStatus=this.status){
  // Keep the previous client able to read its original in-progress batches.
  const value=JSON.stringify(status===defaultTaskStatusBatchStatus?rows:{targetStatus:status,rows});
  this.assertCurrent();
  this.storage.setItem(this.key,value);
  if(this.storage.getItem(this.key)!==value)throw Error('无法保留批量状态，尚未继续发送。');
  this.storedValue=value;
  this.items=rows;
  this.status=status;
 }
 async run(prepare:Prepare,submit:Submit,changed:()=>void=()=>{}){
  if(this.running||this.items.some(row=>row.state==='conflict'))return;
  this.running=true;
  try{
   const pending=this.items.find(row=>row.state==='unknown');
   for(const row of pending?[pending]:this.items){
    if(row.state==='verified')continue;
    const command=row.command??prepare(row,this.status);
    if(!command||!batchStatusCommandMatches(command,row,this.binding,this.status)){
     this.keep(this.items.map(item=>item.id===row.id?{...row,state:'conflict'}:item));
     break;
    }
    this.keep(this.items.map(item=>item.id===row.id?{...row,state:'unknown',command}:item));
    changed();
    let state:BatchStatusOutcome='unknown';
    try{state=await submit(row,command,row.state==='unknown',this.status);}catch{/* Preserve the exact command. */}
    this.keep(this.items.map(item=>item.id===row.id?{...row,state,command}:item));
    if(state!=='verified')break;
   }
  }finally{this.running=false;changed();}
 }
}
