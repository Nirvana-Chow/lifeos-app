'use client';
import Link from 'next/link';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {useTable,type ColumnDef} from '@tanstack/react-table';
import {DataGrid,DataGridContainer,dataGridFeatures} from '../ui-review/reui/data-grid';
import {DataGridTableVirtual} from '../ui-review/reui/data-grid-table-virtual';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '../ui-review/ui/dialog';
import {Button} from '../ui-review/ui/button';
import {dateInCalendarZone,shiftCalendarDate,calendarDayNumber,calendarWeekStart,validateCalendarWindow,type CalendarRecord} from './personal-projection';
import {normalizeCalendarPersonalFields,type CalendarPersonalFields,type CalendarPersonal,type CalendarReference} from './personal-domain';
import {validateCalendarZone,type CalendarSchedule} from './domain';
import {readPersonalCalendarReferences,readPersonalCalendarStatus,readPersonalCalendarSnapshot,readPersonalCalendarRecord,readPersonalCalendarCommand,freezePersonalCalendarCommand,keepPersonalCalendarCommand,clearPersonalCalendarCommand,sendPersonalCalendarCommand,PersonalCalendarClientError,type PersonalCalendarStatus,type CalendarSnapshot,type PersonalCalendarCommand,type CalendarBinding} from './personal-client';
import {PersonalCalendarGrid} from './personal-calendar-grid';
import {CalendarEventScheduleFields} from './event-schedule-fields';
import {CookingPlanEditor,CookingPlanOrigin,type CookingPlanNavigation} from '../cooking/plan-editor';
import layout from './personal-calendar-grid.module.css';
import s from './personal-workbench.module.css';
import {AppleCalendarPreview} from './apple-preview-panel';
import {calendarEventFile,CalendarFileError} from './calendar-ics';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
type View='table'|'calendar'|'week'|'day'|'life-stages';type Kind=CalendarPersonal['calendarKind'];
type Editor={scope:string;record:CalendarRecord|null;fields:CalendarPersonalFields;initial:string};
type CalendarComposer = {
 binding: CalendarBinding;
 fields: {title:string;body:string;schedule:CalendarSchedule|null};
 key: string;
 active: boolean;
 onDismiss: () => void;
 onSaved: () => void;
};
export type CalendarReferenceOptions={projects:{title:string;pin:CalendarReference}[];domains:{title:string;pin:CalendarReference}[];people:{title:string;pin:CalendarReference}[]};
const emptyOptions:CalendarReferenceOptions={projects:[],domains:[],people:[]};
const labels:Record<Kind,string>={event:'日程',anniversary:'生日 / 纪念日',countdown:'倒计时','life-stage':'人生阶段'};
const periodControls={
 month:{previous:'上月',next:'下月'},
 week:{previous:'上周',next:'下周',date:'所在周日期'},
 day:{previous:'上一天',next:'下一天',date:'查看日期'},
} as const;
const statusReadHeadings={
 unavailable:'暂时无法核对日程模块',
 'login-required':'请登录后查看日程',
 denied:'当前账号无法查看日程',
} as const;
const errorText=(error:unknown)=>error instanceof Error?error.message:'操作未完成，请保留输入。';
const scopeOf=(owner:CalendarBinding)=>JSON.stringify([owner.ownerId,owner.spaceId]);
function initialZone(){
 try{
  // The runtime can report a legacy identifier outside the supported calendar format.
  return validateCalendarZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
 }catch{return 'UTC';}
}
const fresh=(kind:Kind='event',timeZone='UTC'):CalendarPersonalFields=>({title:'',text:'',occurredOn:null,personal:{type:'calendar',schemaVersion:1,links:{project:null,domain:null,people:[]},...kind==='event'?{calendarKind:kind,schedule:null}:kind==='anniversary'?{calendarKind:kind,occasion:'anniversary',originOn:null,monthDay:null,calendarSystem:'gregorian',repeat:'yearly',timeZone}:kind==='countdown'?{calendarKind:kind,targetOn:null,timeZone}:{calendarKind:kind,startOn:null,endOn:null}} as CalendarPersonal});
function dateLabel(record:CalendarRecord){const p=record.fields.personal;if(p.calendarKind==='event')return!p.schedule?'未排期':p.schedule.kind==='all-day'?`${p.schedule.startDate} 至 ${p.schedule.endDate}（结束日不含）`:`${p.schedule.startAt} → ${p.schedule.endAt} · ${p.schedule.timeZone}`;if(p.calendarKind==='anniversary')return(p.originOn??p.monthDay??'日期未知')+(p.repeat==='yearly'?' · 每年':'');if(p.calendarKind==='countdown')return p.targetOn??'目标日期未设置';return`${p.startOn??'开始未知'} 至 ${p.endOn??'结束未设置'}`;}
function shiftMonth(month:string, offset:number) {
 const next=new Date(month+'-01T00:00:00Z');next.setUTCMonth(next.getUTCMonth()+offset);return next.toISOString().slice(0,10);
}
function findDateButton(root:HTMLElement|null,date:string){
 return root?.querySelector<HTMLButtonElement>(`button[data-calendar-date="${date}"]`);
}
export function PersonalCalendarWorkbench({navigationGuard,referenceOptions:providedReferences=emptyOptions,compose,initialRecordId,returnHref,cookingPlan}:{compose?:CalendarComposer;initialRecordId?:string;returnHref?:string;navigationGuard?:{current:(()=>boolean)|null};referenceOptions?:CalendarReferenceOptions;cookingPlan?:CookingPlanNavigation}){
 const active=useOwnerPageVerification()!==false&&compose?.active!==false;
 const [rowEstimate,setRowEstimate]=useState(52);
 useEffect(()=>{if(typeof window.matchMedia!=='function')return;const media=window.matchMedia('(min-width:1024px) and (pointer:fine)');const update=()=>setRowEstimate(media.matches?40:52);update();media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
 const [status,setStatus]=useState<PersonalCalendarStatus|null>(null),[snapshot,setSnapshot]=useState<{scope:string;requestKey:string;value:CalendarSnapshot}|null>(null),[view,setView]=useState<View>('calendar');
 const [statusReadFailure,setStatusReadFailure]=useState<keyof typeof statusReadHeadings|null>(null);
 const [zone,setZone]=useState(initialZone),[day,setDay]=useState(()=>dateInCalendarZone(new Date().toISOString(),zone)),[search,setSearch]=useState(''),[kind,setKind]=useState('all');
 const [referenceNotice,setReferenceNotice]=useState<{scope:string;text:string}|null>(null);
 const [loadedReferences,setLoadedReferences]=useState<{scope:string;value:CalendarReferenceOptions}|null>(null);
 const [editor,setEditor]=useState<Editor|null>(null),[pending,setPending]=useState<PersonalCalendarCommand|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[conflict,setConflict]=useState(false);
 const generation=useRef(0),saving=useRef(false),statusRef=useRef(status),editorRef=useRef(editor);statusRef.current=status;editorRef.current=editor;
 const editorIntent=useRef(0);
 const editorTrigger=useRef<{scope:string;button:HTMLButtonElement}|null>(null);
 const calendarRoot=useRef<HTMLElement>(null);
 const pendingDateFocus=useRef<{date:string;scope:string}|null>(null);
 const exportRequest=useRef<AbortController|null>(null);
 const [exportFeedback,setExportFeedback]=useState<{intent:number;phase:'checking'|'done'|'error';text?:string}>();
 useEffect(()=>()=>exportRequest.current?.abort(),[]);
 const openedRoute=useRef<string|null>(null);
 const [routeRetry,setRouteRetry]=useState(0);
 const activeRef=useRef(active);
 useLayoutEffect(()=>{
  activeRef.current=active;
  if(!active){generation.current++;setStatus(null);}
  return()=>{activeRef.current=false;};
 },[active]);
 const currentComposer=useRef<CalendarComposer|undefined>(undefined);
 useLayoutEffect(()=>{
  currentComposer.current=compose;
  return()=>{currentComposer.current=undefined;};
 },[compose]);
 const month=day.slice(0,7),period=view==='day'||view==='week'?view:'month';
 const periodStart=period==='day'?day:period==='week'?calendarWeekStart(day):month+'-01';
 const requestKey=JSON.stringify([period,periodStart,zone,search,kind]);
 const controls=periodControls[period];
 let today:string|null=null;try{today=dateInCalendarZone(new Date().toISOString(),zone);}catch{}
 function navigatePeriod(offset:number){
  try{const selected=period==='month'?shiftMonth(month,offset):shiftCalendarDate(day,offset*(period==='week'?7:1));if(/^\d{4}-\d{2}-\d{2}$/.test(selected))setDay(selected);}catch{}
 }
 const owner=active&&status?.configured?{ownerId:status.ownerId,spaceId:status.spaceId}:null,scope=owner?scopeOf(owner):null;
 const cookingPlanGuard=useRef<(()=>boolean)|null>(null);
 const lastOwner=useRef<CalendarBinding|null>(null);
 if(owner)lastOwner.current=owner;
 const planOwner=lastOwner.current;
 const referenceOptions=providedReferences!==emptyOptions?providedReferences:loadedReferences?.scope===scope?loadedReferences.value:emptyOptions;
 const shown=snapshot?.scope===scope&&snapshot.requestKey===requestKey?snapshot.value:null,shownEditor=editor?.scope===scope?editor:null,shownPending=pending&&scopeOf(pending.binding)===scope?pending:null;
 const dirty=!!editor&&JSON.stringify(editor.fields)!==editor.initial,blocked=busy||!!shownPending,writable=active&&status?.configured===true&&status.writable;
 function moveDateFocus(date:string){
  const root=calendarRoot.current;
  if(!root||!scope)return;
  const button=findDateButton(root,date);
  if(button)button.focus();
  else{
   // The old grid leaves the DOM while the new range is read.
   pendingDateFocus.current={date,scope};
   root.focus({preventScroll:true});
  }
  setDay(date);
 }
 useLayoutEffect(()=>{
  const pendingFocus=pendingDateFocus.current,root=calendarRoot.current;
  if(!pendingFocus)return;
  if(!root||pendingFocus.date!==day||pendingFocus.scope!==scope||
     (view!=='calendar'&&view!=='week')||document.activeElement!==root){
   pendingDateFocus.current=null;
   return;
  }
  if(!shown)return;
  pendingDateFocus.current=null;
  findDateButton(root,day)?.focus();
 },[day,scope,shown,view]);
 const canLeave=()=>!saving.current&&!pending&&cookingPlanGuard.current?.()!==false&&(!editorRef.current||JSON.stringify(editorRef.current.fields)===editorRef.current.initial||window.confirm('放弃尚未保存的日程修改？'));
 useEffect(()=>{if(!navigationGuard)return;navigationGuard.current=canLeave;return()=>{navigationGuard.current=null;};});
 useEffect(()=>{const listener=(event:BeforeUnloadEvent)=>{if(dirty||busy||pending){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',listener);return()=>window.removeEventListener('beforeunload',listener);},[dirty,busy,pending]);
 async function refresh(){
  if(!activeRef.current)return;
  const token=++generation.current;
  let verifiedStatus=false;
  setError('');
  setStatusReadFailure(null);
  try{
   if(compose){await refreshComposer(token,compose);return;}
   const next=await readPersonalCalendarStatus(fetch);
   if(token!==generation.current)return;
   verifiedStatus=true;
   setStatus(next);
   if(!next.configured){setSnapshot(null);setPending(null);return;}
   const binding={ownerId:next.ownerId,spaceId:next.spaceId},nextScope=scopeOf(binding);
   if(statusRef.current?.configured&&scopeOf(statusRef.current)!==nextScope||editorRef.current&&editorRef.current.scope!==nextScope){
    setSnapshot(null);setEditor(null);setPending(null);
   }
   const recovery=readPersonalCalendarCommand(sessionStorage,binding);
   if(token!==generation.current)return;
   setPending(recovery);
   if(recovery&&!editorRef.current)setEditor({scope:nextScope,record:null,fields:structuredClone(recovery.body.fields),initial:''});
   const window=validateCalendarWindow({from:periodStart,to:period==='month'?shiftMonth(month,1):shiftCalendarDate(periodStart,period==='week'?7:1),
    timeZone:zone,search,calendarKind:kind,limit:100});
   const data=await readPersonalCalendarSnapshot(fetch,binding,window);
   if(token===generation.current)setSnapshot({scope:nextScope,requestKey,value:data});
  }catch(cause){
   if(token!==generation.current)return;
   setError(errorText(cause));
   setSnapshot(null);
   const httpStatus=cause instanceof PersonalCalendarClientError?cause.status:null;
   if(!verifiedStatus||httpStatus===401||httpStatus===403){
    setStatus(null);
    setStatusReadFailure(httpStatus===401?'login-required':httpStatus===403?'denied':'unavailable');
    setPending(null);
   }
  }
 }
 async function refreshComposer(token:number,composer:CalendarComposer){
  setStatus(null);
  const next=await readPersonalCalendarStatus(fetch);
  if(token!==generation.current)return;
  if(!next.configured||!next.writable||scopeOf(next)!==scopeOf(composer.binding)){
   setEditor(null);setPending(null);
   throw new PersonalCalendarClientError('当前无法核对日程编辑权限，助手建议已保留。');
  }
  const recovery=readPersonalCalendarCommand(sessionStorage,composer.binding);
  if(recovery&&recovery.key!==composer.key){
   throw new PersonalCalendarClientError('另有待确认的日程保存，请在日程页面核对。');
  }
  const nextScope=scopeOf(next);
  const base=fresh('event',zone);
  const fields:CalendarPersonalFields=recovery?.body.fields??{...base,title:composer.fields.title,text:composer.fields.body,
   personal:{...base.personal,calendarKind:'event',schedule:composer.fields.schedule}};
  setStatus(next);setPending(recovery);
  setEditor(previous=>!recovery&&previous?.scope===nextScope?previous:{scope:nextScope,record:null,fields,initial:JSON.stringify(fields)});

 }
 useEffect(()=>{
  if(active)void refresh();
  return()=>{generation.current++;};
 },[requestKey,active]);
 function close(){
  if(!activeRef.current||!canLeave())return;
  editorIntent.current++;
  exportRequest.current?.abort();
  setEditor(null);
  compose?.onDismiss();
 }
 function restoreEditorFocus(event:Event){
  const target=editorTrigger.current;
  editorTrigger.current=null;
  if(compose||!activeRef.current){event.preventDefault();return;}
  if(target?.scope===scope&&target.button.isConnected){
   event.preventDefault();
   target.button.focus({preventScroll:true});
  }
 }
 async function open(record:CalendarRecord|string|null,{signal,trigger}:{signal?:AbortSignal;trigger?:HTMLButtonElement}={}){
  if(!activeRef.current||!owner||!scope||blocked||!canLeave())return false;
  const token=generation.current,intent=++editorIntent.current;
  exportRequest.current?.abort();
  // Several details can be requested before any editor opens in the same snapshot.
  const isCurrent=()=>activeRef.current&&!signal?.aborted&&token===generation.current&&intent===editorIntent.current;
  const deadline=typeof record==='string'?AbortSignal.timeout(8_000):undefined;
  const requestSignal=signal&&deadline?AbortSignal.any([signal,deadline]):signal??deadline;
  const fetcher:typeof fetch=requestSignal?(url,init)=>fetch(url,{...init,signal:requestSignal}):fetch;
  setError('');setMessage('');
  if(providedReferences===emptyOptions)void readPersonalCalendarReferences(fetcher,owner).then(value=>{
   if(isCurrent()){setLoadedReferences({scope,value});setReferenceNotice(null);}
  }).catch(()=>{
   if(isCurrent())setReferenceNotice({scope,text:'关联选项读取失败，已有引用仍保留。'});
  });
  if(!record){
   const fields=fresh('event',zone);
   editorTrigger.current=trigger?{scope,button:trigger}:null;
   setEditor({scope,record:null,fields,initial:JSON.stringify(fields)});
   return true;
  }
  try{
   const id=typeof record==='string'?record:record.id;
   const current=await readPersonalCalendarRecord(fetcher,owner,id);
   requestSignal?.throwIfAborted();
   if(!isCurrent())return false;
   if(current.id!==id)throw new PersonalCalendarClientError('日程原件与链接不一致。');
   if(typeof record==='string'){
    const verified=await readPersonalCalendarStatus(fetcher);
    requestSignal?.throwIfAborted();
    if(!isCurrent())return false;
    if(!verified.configured){
     generation.current++;
     setStatus(verified);setSnapshot(null);setEditor(null);setPending(null);
     return false;
    }
    if(scopeOf(verified)!==scope)throw new PersonalCalendarClientError('本人空间已变化，无法打开日程原件。',403);
    setStatus(verified);
   }
   if(isCurrent()){
    editorTrigger.current=trigger?{scope,button:trigger}:null;
    setEditor({scope,record:current,fields:structuredClone(current.fields),initial:JSON.stringify(current.fields)});
    return true;
   }
  }catch(cause){
   if(!isCurrent())return false;
   setError(deadline?.aborted?'读取日程原件超时，可以重新读取。':errorText(cause));
   if(typeof record==='string'&&cause instanceof PersonalCalendarClientError&&(cause.status===401||cause.status===403)){
    generation.current++;
    setStatus(null);setSnapshot(null);setEditor(null);setPending(null);
    setStatusReadFailure(cause.status===401?'login-required':'denied');
   }
  }
  return false;
 }
 async function exportSelectedCalendar(){
  const selected=shownEditor,record=selected?.record;
  if(compose||!owner||!scope||!record||dirty||blocked||saving.current)return;
  const token=generation.current,intent=editorIntent.current,controller=new AbortController();
  exportRequest.current?.abort();exportRequest.current=controller;
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]);
  const fetcher:typeof fetch=(url,init)=>fetch(url,{...init,signal});
  const stillSelected=()=>activeRef.current&&exportRequest.current===controller&&!controller.signal.aborted&&
   generation.current===token&&editorIntent.current===intent&&editorRef.current===selected&&
   !saving.current&&document.visibilityState!=='hidden';
  async function verifyOwner(){
   const checked=await readPersonalCalendarStatus(fetcher);
   if(!checked.configured||scopeOf(checked)!==scope)throw Error();
  }
  const readSelected=async()=>{
   const current=await readPersonalCalendarRecord(fetcher,owner,record.id);
   if(current.id!==record.id||current.source.id!==record.source.id||current.revision!==record.revision||
    current.updatedAt!==record.updatedAt||JSON.stringify(current.fields)!==selected.initial){
    throw new CalendarFileError('日程已变化，请重新打开后导出。');
   }
   return current;
  };
  setExportFeedback({intent,phase:'checking'});
  try{
   if(readPersonalCalendarCommand(sessionStorage,owner))throw Error();
   await verifyOwner();
   if(!stillSelected())return;
   const current=await readSelected();
   if(!stillSelected())return;
   const content=await calendarEventFile(current);
   await verifyOwner();
   if(!stillSelected())return;
   // The owner-scoped detail request also checks the session before returning.
   // Read it last so a revision committed during the status check cannot be exported.
   await readSelected();
   signal.throwIfAborted();
   if(!stillSelected())return;
   if(readPersonalCalendarCommand(sessionStorage,owner))throw Error();
   const href=URL.createObjectURL(new Blob([content],{type:'text/calendar;charset=utf-8'}));
   const link=document.createElement('a');
   link.href=href;link.download='lifeos-event.ics';
   try{link.click();}finally{window.setTimeout(()=>URL.revokeObjectURL(href),1_000);}
   setExportFeedback({intent,phase:'done',text:'已导出该日程。'});
  }catch(cause){
   if(stillSelected())setExportFeedback({intent,phase:'error',text:cause instanceof CalendarFileError?cause.message:'无法核对当前日程，未导出。'});
  }finally{
   if(exportRequest.current===controller){
    exportRequest.current=null;
    setExportFeedback(current=>current?.intent===intent&&current.phase==='checking'?undefined:current);
   }
  }
 }
 useEffect(()=>{
  if(!active||!initialRecordId||!scope||blocked||editorRef.current)return;
  const key=JSON.stringify([scope,initialRecordId]);
  if(openedRoute.current===key)return;
  const controller=new AbortController();
  void open(initialRecordId,{signal:controller.signal}).then(opened=>{if(opened&&!controller.signal.aborted)openedRoute.current=key;});
  return()=>controller.abort();
 },[active,initialRecordId,scope,routeRetry]);
 async function send(command:PersonalCalendarCommand){
  if(saving.current||!activeRef.current||!writable||!owner||scopeOf(command.binding)!==scope)return;
  const token=generation.current;
  saving.current=true;setBusy(true);setError('');setConflict(false);
  const request:typeof fetch=(input,init)=>{
   // A background or locked editor may finish verifying a dispatched save, but may not dispatch a new write.
   const current=currentComposer.current;
   if(init?.method&&(!activeRef.current||compose&&current?.key!==compose.key||token!==generation.current||
      document.visibilityState==='hidden')){
    throw new PersonalCalendarClientError('会话已变化，原请求已保留。');
   }
   return fetch(input,init);
  };
  try{
   try{keepPersonalCalendarCommand(sessionStorage,command);}
   catch{throw new PersonalCalendarClientError('浏览器不能保留待确认请求，保存尚未发送。');}
   setPending(command);
   const result=await sendPersonalCalendarCommand(request,sessionStorage,command);
   if(compose){
    // The client verified the receipt and binding again after readback.
    const current=currentComposer.current;
    if(current?.key===compose.key)current.onSaved();
    return;
   }
   // A confirmed request must not become an editable draft again after the lock.
   const savedScope=scopeOf(command.binding),currentStatus=statusRef.current;
   if(currentStatus?.configured&&scopeOf(currentStatus)!==savedScope||editorRef.current&&editorRef.current.scope!==savedScope)return;
   setPending(current=>current?.key===command.key?null:current);
   setEditor(current=>current?.scope===savedScope?null:current);
   setMessage(result.current.revision===result.receipt.revision?'已保存并读回日程。':'保存已确认；这条日程随后还有新版本。');
   await refresh();
  }catch(cause){
   if(token===generation.current){
    setError(errorText(cause));setConflict(cause instanceof PersonalCalendarClientError&&cause.status===409&&!cause.uncertain);
   }
  }finally{saving.current=false;setBusy(false);}
 }

 async function save(){if(!shownEditor||!owner)return;try{await send(shownPending??freezePersonalCalendarCommand(owner,shownEditor.fields,shownEditor.record,compose?.key??crypto.randomUUID()));}catch(cause){setError(errorText(cause));}}
 async function rebase(){
  if(!activeRef.current||!shownPending?.path||!owner||!conflict||busy)return;
  const token=generation.current;
  setBusy(true);
  try{
   const current=await readPersonalCalendarRecord(fetch,owner,shownPending.path.slice(1));
   if(!activeRef.current||token!==generation.current)return;
   clearPersonalCalendarCommand(sessionStorage,shownPending);
   setEditor({scope:scope!,record:current,fields:structuredClone(shownPending.body.fields),initial:JSON.stringify(current.fields)});
   setPending(null);setConflict(false);setError('');setMessage('已读取最新版本，原草稿保留，请核对后保存。');
  }catch(cause){if(token===generation.current)setError(errorText(cause));}
  finally{setBusy(false);}
 }
 const columns=useMemo<ColumnDef<typeof dataGridFeatures,CalendarRecord>[]>(()=>[
 {id:'title',header:'名称',size:250,minSize:180,accessorFn:record=>record.fields.title,cell:({row})=><button className={s.title} onClick={()=>void open(row.original)} aria-label={`查看日程：${row.original.fields.title}`}>{row.original.fields.title}</button>},
 {id:'kind',header:'类别',size:150,accessorFn:record=>labels[record.fields.personal.calendarKind]},
 {id:'date',header:'日期与时区',size:330,accessorFn:dateLabel},
 {id:'source',header:'来源',size:130,accessorFn:()=>'个人录入'},
 {id:'revision',header:'版本',size:80,accessorFn:record=>record.revision},
 ],[scope,blocked,zone]);
 const table=useTable({features:dataGridFeatures,data:shown?.entries??[],columns,getRowId:record=>record.id,enableRowSelection:false,state:{pagination:{pageIndex:0,pageSize:Math.max(shown?.entries.length??0,1)}},autoResetPageIndex:false});
 const p=shownEditor?.fields.personal;
 const exportResult=exportFeedback?.intent===editorIntent.current&&!dirty?exportFeedback:undefined;
 const exportable=shownEditor?.record?.fields.personal;
 const editFields=(patch:Partial<CalendarPersonalFields>)=>setEditor(current=>current?{...current,fields:{...current.fields,...patch}}:current);
 const editPersonal=(patch:Record<string,unknown>)=>{if(p)editFields({personal:{...p,...patch} as CalendarPersonal});};
 const overviewLink=returnHref&&<Button variant="outline" asChild><Link href={returnHref}>返回总览</Link></Button>;
 const stageRows=shown?.entries.filter(record=>record.fields.personal.calendarKind==='life-stage')??[];
 const datedStages=stageRows.flatMap(record=>{const stage=record.fields.personal as Extract<CalendarPersonal,{calendarKind:'life-stage'}>;return stage.startOn&&stage.endOn?[stage]:[];}),stageStart=datedStages.length?Math.min(...datedStages.map(stage=>calendarDayNumber(stage.startOn!))):0,stageEnd=datedStages.length?Math.max(...datedStages.map(stage=>calendarDayNumber(stage.endOn!)))+1:1;
 return <section ref={calendarRoot} tabIndex={!compose&&(view==='calendar'||view==='week')?-1:undefined}
  className={compose?undefined:s.page+' '+layout.workbench} aria-label={compose?undefined:'个人日程'}>
  {!compose&&cookingPlan&&planOwner&&<CookingPlanEditor key={scopeOf(planOwner)} binding={planOwner} zone={zone}
   active={!!owner&&!shownPending&&!shownEditor} writable={writable} plan={cookingPlan} guard={cookingPlanGuard}/>}
  {!compose&&<>
  <div className={s.toolbar}>{overviewLink}{'date' in controls?<label>{controls.date}<input type="date" value={day} disabled={blocked} onChange={event=>{if(/^\d{4}-\d{2}-\d{2}$/.test(event.target.value))setDay(event.target.value);}}/></label>:<label>月历月份<input type="month" value={month} disabled={blocked} onChange={event=>{if(/^\d{4}-\d{2}$/.test(event.target.value))setDay(event.target.value+'-01');}}/></label>}<Button type="button" variant="outline" disabled={blocked} onClick={()=>navigatePeriod(-1)}>{controls.previous}</Button><Button type="button" variant="outline" disabled={blocked||!today} onClick={()=>{if(today)setDay(today);}}>今天</Button><Button type="button" variant="outline" disabled={blocked} onClick={()=>navigatePeriod(1)}>{controls.next}</Button><label>查看时区<input aria-label="查看时区" value={zone} disabled={blocked} onChange={event=>setZone(event.target.value)}/></label><label className={s.search}>搜索<input type="search" value={search} disabled={blocked} onChange={event=>setSearch(event.target.value)} placeholder="名称或正文"/></label><label>类别<select aria-label="日程类别筛选" value={kind} disabled={blocked} onChange={event=>setKind(event.target.value)}><option value="all">全部类别</option>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><Button variant="outline" disabled={busy} onClick={()=>{void refresh();if(initialRecordId)setRouteRetry(value=>value+1);}}>重新读取</Button><Button disabled={!writable||blocked} onClick={()=>void open(null)}>新建日程</Button></div>
  {error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status">{message}</p>}
  {status&&<AppleCalendarPreview key={JSON.stringify([month,zone,scope])} month={month} timeZone={zone}/>}
  {statusReadFailure?<div className={s.unavailable}><h2>{statusReadHeadings[statusReadFailure]}</h2></div>:
   !status?<p role="status">正在核对日程模块…</p>:!status.configured?<div className={s.unavailable}><h2>个人日程尚未开放</h2><p>{status.reason??'共享存储与权限尚未就绪，当前没有读取或保存日程。'}</p></div>:<>
   <div className={s.sourceLine} aria-label="日程来源">{status.sources.map(source=><span key={source.id}>{source.label}：{source.connected?source.readOnly?'只读':'可读写':'未连接'}</span>)}</div>
   <div className={s.views}><div role="group" aria-label="日程视图">{([['table','表格'],['calendar','月历'],['week','周历'],['day','日视图'],['life-stages','人生阶段']] as const).map(([value,label])=><Button variant="ghost" key={value} aria-pressed={view===value} onClick={()=>setView(value)}>{label}</Button>)}</div><span role="status">{shown?`${shown.total} 条 · 已完整读取`:'尚未完整读到记录'}</span></div>
   {shownPending&&<div className={s.pending} role="status"><p>保存结果尚未确认，原请求已保留。</p><Button variant="outline" disabled={busy||!writable} onClick={()=>void send(shownPending)}>重试原请求</Button>{conflict&&shownPending.path&&<Button variant="outline" disabled={busy} onClick={()=>void rebase()}>读取最新版本，保留草稿</Button>}</div>}
   {shown&&view==='table'&&<div className={s.table} data-personal-calendar-grid="reui"><DataGridContainer><DataGrid table={table} recordCount={shown.total} i18n={{labels:{empty:'没有符合条件的日程'}}} tableLayout={{width:'fixed',headerSticky:true,columnsResizable:true,cellSelection:false}}><DataGridTableVirtual height="100%" estimateSize={rowEstimate} overscan={10}/></DataGrid></DataGridContainer></div>}
   {shown&&(view==='calendar'||view==='week'||view==='day')&&<PersonalCalendarGrid snapshot={shown} mode={period} day={day} today={today}
    selectDay={setDay} moveDateFocus={moveDateFocus} openRecord={(record,trigger)=>void open(record,{trigger})} blocked={blocked}/>}
   {shown&&view==='life-stages'&&<section className={s.stages} aria-label="人生阶段记录">{stageRows.length?<ol>{stageRows.map(record=>{const stage=record.fields.personal as Extract<CalendarPersonal,{calendarKind:'life-stage'}>;return<li key={record.id}><Button variant="ghost" onClick={()=>void open(record)}>{record.fields.title}</Button><p>{stage.startOn?<time dateTime={stage.startOn}>{stage.startOn}</time>:'开始未知'} 至 {stage.endOn?<time dateTime={stage.endOn}>{stage.endOn}</time>:'结束未设置'}</p>{stage.startOn&&stage.endOn?<><svg className={s.stageTrack} viewBox="0 0 1000 18" preserveAspectRatio="none" role="img" aria-label={`${record.fields.title}：${stage.startOn} 至 ${stage.endOn}`}><rect x={(calendarDayNumber(stage.startOn)-stageStart)/(stageEnd-stageStart)*1000} y={3} width={(calendarDayNumber(stage.endOn)-calendarDayNumber(stage.startOn)+1)/(stageEnd-stageStart)*1000} height={12} rx={3}/></svg><p className={s.stageDuration}>共 {calendarDayNumber(stage.endOn)-calendarDayNumber(stage.startOn)+1} 个自然日（含首尾）</p></>:<p>日期尚不完整，未生成时间区间。</p>}</li>;})}</ol>:<p>还没有人生阶段记录。可以新建并明确起止日期。</p>}</section>}
   {!!shown?.projection.countdowns.length&&<section className={s.countdowns} aria-label="倒计时"><h3>倒计时</h3>{shown.projection.countdowns.map(item=><p key={item.recordId}>{shown.entries.find(record=>record.id===item.recordId)?.fields.title}：{item.daysRemaining===null?'日期未设置':item.daysRemaining===0?'今天':item.daysRemaining>0?`还有 ${item.daysRemaining} 天`:`已过去 ${-item.daysRemaining} 天`}<small>（按记录时区，截至 {item.asOfDate}）</small></p>)}</section>}
   {!!shown?.projection.unscheduled.length&&<p className={s.meta}>另有 {shown.projection.unscheduled.length} 条日期未完整设置，保留在表格中。</p>}
  </>}
  </>}
  <Dialog open={active&&(!!shownEditor||compose?.active===true)} onOpenChange={open=>{if(!open)close();}}><DialogContent className={s.editor} showCloseButton={false} onCloseAutoFocus={restoreEditorFocus} onEscapeKeyDown={event=>{if(blocked)event.preventDefault();}} onPointerDownOutside={event=>{event.preventDefault();close();}} aria-describedby="calendar-editor-description">
   <header><div><DialogTitle>{!shownEditor?'核对日程权限':shownPending?'待确认日程':shownEditor.record?'编辑日程':'新建日程'}</DialogTitle>
    <DialogDescription id="calendar-editor-description">{shownEditor?'日期与关联由你明确填写；保存后重新读取同一记录。':error||'正在核对日程编辑权限…'}</DialogDescription></div>
    <Button variant="ghost" disabled={blocked} onClick={close}>{shownEditor?'关闭':'关闭日程编辑'}</Button></header>
   {shownEditor&&p&&<form onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={blocked||!writable}><label>名称<input autoFocus required maxLength={240} value={shownEditor.fields.title} onChange={event=>editFields({title:event.target.value})}/></label><div className={s.formRow}><label>记录类别<select aria-label="记录类别" value={p.calendarKind} onChange={event=>{const fields=fresh(event.target.value as Kind,zone);editFields({personal:{...fields.personal,links:p.links}});}}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
    {p.calendarKind==='event'&&<CalendarEventScheduleFields schedule={p.schedule} zone={zone} onChange={schedule=>editPersonal({schedule})}/>}
    {p.calendarKind==='anniversary'&&<><div className={s.formRow}><label>纪念类别<select aria-label="纪念类别" value={p.occasion} onChange={event=>editPersonal({occasion:event.target.value})}><option value="anniversary">纪念日</option><option value="birthday">生日</option></select></label><label>日期精度<select aria-label="日期精度" value={p.originOn!==null?'full':p.monthDay!==null?'month-day':'unknown'} onChange={event=>editPersonal(event.target.value==='full'?{originOn:'',monthDay:null}:event.target.value==='month-day'?{originOn:null,monthDay:'',repeat:'yearly'}:{originOn:null,monthDay:null})}><option value="unknown">未知，暂不排期</option><option value="full">完整日期</option><option value="month-day">仅知道月日</option></select></label></div>{p.originOn!==null&&<label>原始日期<input type="date" required value={p.originOn} onChange={event=>editPersonal({originOn:event.target.value})}/></label>}{p.monthDay!==null&&<label>月日（MM-DD，年份未知）<input required placeholder="02-29" pattern="[0-9]{2}-[0-9]{2}" value={p.monthDay} onChange={event=>editPersonal({monthDay:event.target.value})}/></label>}<label>重复<select value={p.repeat} onChange={event=>editPersonal({repeat:event.target.value})}><option value="yearly">每年</option><option value="none" disabled={p.monthDay!==null}>不重复</option></select></label><label>记录时区<input required value={p.timeZone} onChange={event=>editPersonal({timeZone:event.target.value})}/></label><p className={s.meta}>当前支持公历。闰日不自动移动到其他日期。</p></>}
    {p.calendarKind==='countdown'&&<><label>目标日期（可留空）<input type="date" value={p.targetOn??''} onChange={event=>editPersonal({targetOn:event.target.value||null})}/></label><label>记录时区<input required value={p.timeZone} onChange={event=>editPersonal({timeZone:event.target.value})}/></label></>}
    {p.calendarKind==='life-stage'&&<div className={s.formRow}><label>阶段开始（可留空）<input type="date" value={p.startOn??''} onChange={event=>editPersonal({startOn:event.target.value||null})}/></label><label>阶段结束（可留空，含当天）<input type="date" value={p.endOn??''} onChange={event=>editPersonal({endOn:event.target.value||null})}/></label></div>}
    <label>正文<textarea rows={4} maxLength={16384} value={shownEditor.fields.text} onChange={event=>editFields({text:event.target.value})}/></label>
    {!compose&&<>{referenceNotice?.scope===scope&&<p role="status" className={s.meta}>{referenceNotice.text}</p>}
    <div className={s.formRow}>{(['project','domain'] as const).map(type=><label key={type}>{type==='project'?'关联项目':'关联领域'}<select value={p.links[type]?.id??''} onChange={event=>{const option=referenceOptions[type==='project'?'projects':'domains'].find(option=>option.pin.id===event.target.value);editPersonal({links:{...p.links,[type]:option?.pin??null}});}}><option value="">不关联</option>{p.links[type]&&!referenceOptions[type==='project'?'projects':'domains'].some(option=>option.pin.id===p.links[type]?.id)&&<option value={p.links[type]!.id}>原关联（待核对）</option>}{referenceOptions[type==='project'?'projects':'domains'].map(option=><option key={option.pin.id} value={option.pin.id}>{option.title}</option>)}</select></label>)}</div>
    <details><summary>关联人物（可选）</summary>{!referenceOptions.people.length&&<p className={s.meta}>未提供可选人物；不会自动读取通讯录。</p>}{p.links.people.filter(pin=>!referenceOptions.people.some(option=>option.pin.id===pin.id)).map(pin=><label key={pin.id} className={s.person}><input type="checkbox" checked onChange={()=>editPersonal({links:{...p.links,people:p.links.people.filter(value=>value.id!==pin.id)}})}/>原关联人物（待核对，取消勾选可移除）</label>)}{referenceOptions.people.map(option=><label key={option.pin.id} className={s.person}><input type="checkbox" checked={p.links.people.some(pin=>pin.id===option.pin.id)} onChange={event=>editPersonal({links:{...p.links,people:event.target.checked?[...p.links.people.filter(pin=>pin.id!==option.pin.id),option.pin]:p.links.people.filter(pin=>pin.id!==option.pin.id)}})}/>{option.title}</label>)}</details>
    </>}
   {cookingPlan&&owner&&shownEditor.record&&p.calendarKind==='event'&&<CookingPlanOrigin binding={owner} entry={shownEditor.record} mayLeave={canLeave}/>}
   {shownEditor.record&&<details><summary>来源与版本</summary><p className={s.meta}>个人录入 · 版本 {shownEditor.record.revision}<br/>记录：{shownEditor.record.id}<br/>来源：{shownEditor.record.source.id}<br/>记录时间：{shownEditor.record.source.asOf}</p></details>}
   </fieldset>{error&&<p role="alert" className={s.error}>{error}</p>}{shownPending&&<p role="status">原请求待确认，草稿已锁定。</p>}
   {!compose&&!shownPending&&exportable?.calendarKind==='event'&&exportable.schedule&&<>
    <Button type="button" variant="outline" disabled={blocked||dirty||exportResult?.phase==='checking'} onClick={()=>void exportSelectedCalendar()}>下载日历文件（.ics）</Button>
    {exportResult?.text&&<p role={exportResult.phase==='error'?'alert':'status'}>{exportResult.text}</p>}
   </>}
   <footer>{shownPending?<><Button type="button" variant="outline" disabled={busy||!writable} onClick={()=>void send(shownPending)}>重试原请求</Button>{conflict&&shownPending.path&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void rebase()}>读取最新版本，保留草稿</Button>}</>:<Button type="submit" disabled={blocked||!writable}>{busy?'正在保存…':'保存日程'}</Button>}<Button type="button" variant="outline" disabled={blocked} onClick={close}>取消</Button>{!blocked&&initialRecordId===shownEditor.record?.id&&overviewLink}</footer></form>}
  </DialogContent></Dialog>
 </section>;
}
