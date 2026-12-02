'use client';
import {useContext,useEffect,useState} from 'react';
import {TaskStatusBatchContext} from '../personal-candidate/task-status-batch-context';
import {TaskStatusBatch,TaskStatusBatchChanged,defaultTaskStatusBatchStatus,taskStatusBatchLimit,type BatchStatus,type BatchStatusTarget} from '../personal-candidate/task-status-batch';
import {taskStatusLabels} from '../personal-candidate/task-editor-state';
import {todoStatuses} from '../platform/domain';
import type {TaskGridProps,TaskRow} from './contract';
import {Button} from './ui/button';

type Identity=Pick<TaskRow,'id'|'revision'>;
type PreviewTarget=BatchStatusTarget&{priorStatus:TaskRow['status']};

export function useTaskStatusBatch(props:TaskGridProps,editorOpen:boolean){
 const access=useContext(TaskStatusBatchContext);
 const binding=props.flatLabels?access?.binding:undefined;
 const ownerId=binding?.ownerId,spaceId=binding?.spaceId;
 const [stored,setStored]=useState<{ownerId:string;spaceId:string;batch:TaskStatusBatch|null}|null>(null);
 const [selection,setSelection]=useState<Map<string,Identity>|null>(null);
 const [targetStatus,setTargetStatus]=useState<BatchStatus>(defaultTaskStatusBatchStatus);
 const [preview,setPreview]=useState<{targets:readonly PreviewTarget[];status:BatchStatus}|null>(null);
 const [error,setError]=useState('');
 const [,redraw]=useState(0);
 const batch=stored&&stored.ownerId===ownerId&&stored.spaceId===spaceId?stored.batch:null;
 useEffect(()=>{
  setSelection(null);setTargetStatus(defaultTaskStatusBatchStatus);setPreview(null);setError('');
  if(!ownerId||!spaceId)return;
  try{setStored({ownerId,spaceId,batch:new TaskStatusBatch({ownerId,spaceId},window.sessionStorage)});}
  catch{
   setStored({ownerId,spaceId,batch:null});setError('暂时无法核对已保留的批量状态。');
  }
 },[ownerId,spaceId]);
 if(!access||!binding)return {selection:null,controls:null,start:null};
 const enabled=props.writable===true&&!props.blocked&&!editorOpen;
 const visible=selection?props.tasks.filter(row=>selection.get(row.id)?.revision===row.revision&&row.status!==targetStatus):[];
 const pending=batch?.rows.find(row=>row.state==='unknown');
 const resume=enabled||!!pending?.command&&access.ownsPending(pending.command);
 const queued=batch?.rows.some(row=>row.state==='queued');
 const conflict=batch?.rows.some(row=>row.state==='conflict');
 const confirmed=batch?.rows.filter(row=>row.state==='verified').length??0;
 const reportError=(reason:unknown)=>{
  if(reason instanceof TaskStatusBatchChanged){
   try{setStored({...binding,batch:new TaskStatusBatch(binding,window.sessionStorage)});}
   catch{/* Preserve the current view when the ledger cannot be reread. */}
  }
  setError(reason instanceof Error?reason.message:'无法继续批量修改状态。');
 };
 const run=async()=>{
  if(!batch)return;
  setError('');
  try{await batch.run(access.prepare,access.submit,()=>redraw(value=>value+1));}
  catch(reason){reportError(reason);}
 };
 const updateSelection=(task:TaskRow,checked:boolean)=>{
  if(!enabled||preview)return;
  setSelection(previous=>{
   if(!previous||checked&&!previous.has(task.id)&&previous.size>=taskStatusBatchLimit)return previous;
   const next=new Map(previous);
   if(checked)next.set(task.id,{id:task.id,revision:task.revision});else next.delete(task.id);
   return next;
  });
 };
 const inspect=()=>{
  const targets=visible.map(row=>{
   const target=access.describe(row,targetStatus);
   return target?{...target,priorStatus:row.status}:null;
  });
  if(!targets.length||targets.some(target=>!target)){setError('部分待办已变化，请重新选择。');return;}
  setError('');setPreview({targets:targets.filter(target=>target!==null),status:targetStatus});
 };
 const confirm=()=>{
  if(!batch||!preview||!enabled)return;
  if(preview.status!==targetStatus||preview.targets.some(target=>!visible.some(row=>row.id===target.id&&row.revision===target.revision))){
   setPreview(null);setError('可见待办已变化，请重新预览。');return;
  }
  try{batch.start(preview.targets.map(({priorStatus,...target})=>target),preview.status);setSelection(null);setPreview(null);void run();}
  catch(reason){reportError(reason);}
 };
 const start=batch&&!batch.rows.length&&!selection?{
  disabled:!enabled,
  onClick:()=>{if(access.beforeStart()){setTargetStatus(defaultTaskStatusBatchStatus);setSelection(new Map());}},
 }:null;
 const controls=<>
  {batch&&selection&&!preview&&<div role="group" aria-label="待办批量选择">
   <span>已选 {selection.size} 条，本次可处理 {visible.length} 条</span>
   <label>目标状态<select disabled={!enabled} value={targetStatus} onChange={event=>{
    const status=todoStatuses.find(status=>status===event.target.value);
    if(status){setError('');setTargetStatus(status);}
   }}>{todoStatuses.map(status=><option key={status} value={status}>{taskStatusLabels[status]}</option>)}</select></label>
   <Button variant="outline" type="button" disabled={!enabled||!visible.length} onClick={inspect}>预览修改为{taskStatusLabels[targetStatus]}</Button>
   <Button variant="ghost" type="button" onClick={()=>{setSelection(null);setError('');}}>退出多选</Button>
  </div>}
  {batch&&preview&&<div role="group" aria-label="批量状态确认">
   <p>将 {preview.targets.length} 条待办设为{taskStatusLabels[preview.status]}。</p>
   <ul className="max-h-32 overflow-auto break-words">{preview.targets.map(row=><li key={row.id}>{row.title} · {taskStatusLabels[row.priorStatus]}</li>)}</ul>
   <Button type="button" disabled={!enabled} onClick={confirm}>确认批量修改</Button>
   <Button variant="ghost" type="button" onClick={()=>setPreview(null)}>返回选择</Button>
  </div>}
  {!!batch?.rows.length&&<div role="group" aria-label="批量状态结果">
   <p>目标状态 · {taskStatusLabels[batch.targetStatus]}</p>
   <p role="status">{confirmed} / {batch.rows.length} 条已核对{pending?'，已停止后续修改':conflict?'，有待办版本待核对':''}</p>
   {pending&&queued&&<p>这次只核对原请求，剩余待办可在核对后继续。</p>}
   <ul className="max-h-32 overflow-auto break-words">{batch.rows.map(row=><li key={row.id}>{row.title} · {row.state==='verified'?'已核对':row.state==='conflict'?'需重新核对':row.state==='unknown'?'结果待确认':'未提交'}</li>)}</ul>
   {!conflict&&(pending||queued)&&<Button variant="outline" type="button" disabled={batch.busy||!resume} onClick={()=>void run()}>继续原批次</Button>}
   {!pending&&<Button variant="ghost" type="button" disabled={batch.busy} onClick={()=>{
    try{batch.clear();setError('');redraw(value=>value+1);}catch(reason){reportError(reason);}
   }}>关闭批次结果</Button>}
  </div>}
  {error&&<p role="alert">{error}</p>}
 </>;
 return {controls,start,selection:batch&&selection?{selected:selection,update:updateSelection,
  disabled:!enabled||!!preview,limit:taskStatusBatchLimit}:null};
}
