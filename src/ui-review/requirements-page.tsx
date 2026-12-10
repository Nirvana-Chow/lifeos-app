'use client';

import {useCallback,useEffect,useId,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {requirements,selectRequirements,type Requirement,type RequirementFilters} from '../platform/requirements';
import {RequirementsTable,RequirementsBoard,RequirementsGantt,implementationLabels,acceptanceLabels,type RequirementView,type RequirementGrouping} from './requirements-views';
import {RequirementDetail} from './requirements-detail';
import {RequirementMutationSession,fetchRequirementRead,makeRequirementCommand,readRequirementItem,readRequirementsSnapshot,type RequirementBinding,type RequirementMutationState} from '../requirements-candidate/client';
import {requirementDepartureAllowed} from '../requirements-candidate/navigation';
import type {RequirementFields} from '../requirements-candidate/domain';
import type {RequirementItem,RequirementsSnapshot} from '../requirements-candidate/service';
import {deliveryLabels,formatDeliveryTime,isRequirementEvidenceTime,requirementDelivery,type DeliveryState} from './requirements-delivery';
import {savedProgressEntries,savedRequirementWorkflow,workflowProgressLabels,workflowState} from './requirements-progress';
import {requirementRowProgress} from './requirements-row-progress';
import {Button} from './ui/button';
import styles from './requirements-page.module.css';

const baseline=requirements();
const phases=baseline.roadmap?.phases.toSorted((a,b)=>a.order-b.order)??[];
const idle:RequirementMutationState={phase:'idle',pending:null,saved:null,observed:null,error:''};
const noSubscribe=()=>()=>{};
const emptyFields=():RequirementFields=>({title:'',body:'',phaseId:phases[0]?.id??'foundation',priority:'P2',plannedStartOn:null,plannedEndOn:null});
const createPreview=(fields:RequirementFields):Requirement=>({id:'new-requirement',version:1,title:'新增需求',description:fields.body,status:'not_started',delivery:'backlog',sourceRefs:[],acceptanceCriteria:[],evidence:[],blockedBy:[]});
const viewLabels:Record<RequirementView,string>={table:'表格',board:'看板',gantt:'甘特'};
type SummaryRange='all'|'pending'|'completed';
const workflowFilterStates=['planned','in_progress','awaiting_review','blocked','done'] as const;
type WorkflowFilter='all'|typeof workflowFilterStates[number];
const summaryLabels:Record<SummaryRange,string>={all:'总需求',completed:'已完成',pending:'未完成'};
const readError='需求读取暂不可用，当前内容尚未刷新。';

function updateVerifiedSnapshot(snapshot:RequirementsSnapshot|null,entry:RequirementItem){
 const previous=snapshot?.items.find(item=>item.id===entry.id);
 if(!snapshot||!previous||entry.requirement.id!==entry.id||entry.revision<previous.revision||entry.baselineConflict||
    (previous.sourceId!==null&&previous.sourceId!==entry.sourceId))return null;
 const a=previous.baselineBinding,b=entry.baselineBinding;
 if((a===null)!==(b===null)||a&&b&&(a.baselineVersion!==b.baselineVersion||a.itemVersion!==b.itemVersion||a.digest!==b.digest))return null;
 // A one-row read cannot move the time boundary for the rest of the pool.
 const latestFollowUp=savedProgressEntries(entry.fields.body)[0];
 if(latestFollowUp&&!(Date.parse(latestFollowUp.at)<=Date.parse(snapshot.observedAt)))return null;
 return {...snapshot,items:snapshot.items.map(item=>item.id===entry.id?entry:item)};
}

/** The server composes private records; browser storage retains only unresolved commands. */
export function RequirementsPage({container,navigationGuard,scope,concealed=false}:{container?:HTMLElement|null;navigationGuard?:{current:(()=>boolean)|null};scope?:string;concealed?:boolean}={}){
 const summaryId=useId();
 const [filters,setFilters]=useState<RequirementFilters>({});
 const [range,setRange]=useState<SummaryRange>('pending');
 const [summaryRange,setSummaryRange]=useState<SummaryRange>('all');
 const [management,setManagement]=useState(false);
 const [view,setView]=useState<RequirementView>('table');
 const [progressFilter,setProgressFilter]=useState<DeliveryState|'all'>('all');
 const [workflowFilter,setWorkflowFilter]=useState<WorkflowFilter>('all');
 const [grouping,setGrouping]=useState<RequirementGrouping>('none');
 const filterDisclosure=useRef<HTMLDetailsElement>(null);
 const chooseView=(next:RequirementView)=>{if(filterDisclosure.current)filterDisclosure.current.open=false;setView(next);};
 const [selected,setSelected]=useState<Requirement|null>(null);
 const [expanded,setExpanded]=useState(false);
 const [pool,setPool]=useState<RequirementsSnapshot|null>(null),[binding,setBinding]=useState<RequirementBinding|null>(null),[writable,setWritable]=useState(false),[availability,setAvailability]=useState('正在读取需求…'),[publicOnly,setPublicOnly]=useState(false);
 // Keep only the verified time when an authorized refresh cannot replace the list.
 const [detailObservation,setDetailObservation]=useState<(RequirementBinding&{at:string})|null>(null);
 const verifiedSnapshot=useRef<RequirementsSnapshot|null>(null);
 const snapshotRead=useRef<AbortController|null>(null);
 const pendingObservation=useRef<{entry:RequirementItem;created:boolean;detail:number}|null>(null);
 const [checkingSave,setCheckingSave]=useState(false);
 const [session,setSession]=useState<RequirementMutationSession|null>(null),[editorItem,setEditorItem]=useState<RequirementItem|null>(null),[creating,setCreating]=useState(false),[detailLoading,setDetailLoading]=useState(false);
 const mutation=useSyncExternalStore(session?.subscribe??noSubscribe,session?.getSnapshot??(()=>idle),()=>idle);
 const handledObservation=useRef<RequirementItem|null>(null);
 const opener=useRef<HTMLButtonElement|null>(null),viewButton=useRef<HTMLButtonElement|null>(null),dirty=useRef(false),currentPhase=useRef(mutation.phase),activeBinding=useRef<RequirementBinding|null>(null),sessionRef=useRef<RequirementMutationSession|null>(null),generation=useRef(0),detailGeneration=useRef(0);
 currentPhase.current=mutation.phase;
 const mayDepart=useCallback(()=>requirementDepartureAllowed({dirty:dirty.current,phase:currentPhase.current},()=>window.confirm('需求内容尚未保存，确定放弃这些修改并离开？'),()=>window.alert('需求保存结果尚未确认，请先恢复原请求并读取结果。')),[]);
 const closeDetail=useCallback(()=>{
  detailGeneration.current++;dirty.current=false;setSelected(null);setEditorItem(null);setCreating(false);setDetailLoading(false);
 },[]);
 const closePrivate=useCallback((allowPublic:boolean,message:string)=>{generation.current++;snapshotRead.current?.abort();closeDetail();activeBinding.current=null;verifiedSnapshot.current=null;pendingObservation.current=null;setCheckingSave(false);sessionRef.current?.invalidateBinding();setSession(null);setBinding(null);setPool(null);setDetailObservation(null);setPublicOnly(allowPublic);setWritable(false);setAvailability(message);},[closeDetail]);
 const reload=useCallback(async(afterSave=false)=>{
  const epoch=++generation.current;
  snapshotRead.current?.abort();
  const request=new AbortController();
  snapshotRead.current=request;
  const previous=verifiedSnapshot.current;
  verifiedSnapshot.current=null;
  let sameScopeConfirmed=false;
  try{
   const status=await fetch('/api/platform/personal/status',{credentials:'same-origin',cache:'no-store',signal:request.signal});
   if(epoch!==generation.current)return;
   if(status.status===401||status.status===403){closePrivate(false,'当前账号不能读取本人需求，请恢复本人登录。');return;}
   if(!status.ok)throw Error();
   const value=await status.json();
   if(epoch!==generation.current)return;
   if(typeof value.ownerId!=='string'||typeof value.spaceId!=='string')throw Error();
   const next={ownerId:value.ownerId,spaceId:value.spaceId};
   const bound=activeBinding.current;
   if((scope&&JSON.stringify([next.ownerId,next.spaceId])!==scope)||(bound&&(bound.ownerId!==next.ownerId||bound.spaceId!==next.spaceId))){closePrivate(false,'当前本人身份或空间已变化，请重新打开需求池。');return;}
   if(value.requirementsEnabled!==true){closePrivate(true,'当前仅可查看公开需求。');return;}
   sameScopeConfirmed=!!bound;
   if(value.writable!==true)setWritable(false);
   const observation=pendingObservation.current;
   let snapshot=bound&&afterSave&&observation&&!observation.created?updateVerifiedSnapshot(previous,observation.entry):null;
   if(!snapshot){
    const result=await fetchRequirementRead('snapshot',fetch,request.signal);
    if(epoch!==generation.current)return;
    if(result.status===401||result.status===403||result.status===404){closePrivate(false,'当前账号不能读取本人需求，请恢复本人登录。');return;}
    if(!result.ok)throw Error();
    snapshot=readRequirementsSnapshot(await result.json());
    if(epoch!==generation.current)return;
   }
   if(!isRequirementEvidenceTime(snapshot.observedAt))throw Error();
   if(activeBinding.current?.ownerId!==next.ownerId||activeBinding.current?.spaceId!==next.spaceId){
    sessionRef.current?.invalidateBinding();activeBinding.current=next;
    const storage={getItem:(key:string)=>window.localStorage.getItem(key),setItem:(key:string,text:string)=>window.localStorage.setItem(key,text),removeItem:(key:string)=>window.localStorage.removeItem(key)};
    const writer=new RequirementMutationSession({binding:next,storage,assertBinding:()=>activeBinding.current?.ownerId===next.ownerId&&activeBinding.current?.spaceId===next.spaceId});sessionRef.current=writer;setSession(writer);
   }
   if(observation){
    const {entry,created,detail}=observation;
    pendingObservation.current=null;
    setCheckingSave(false);
    const latest=bound&&entry.requirement.id===entry.id&&snapshot.items.find(item=>item.id===entry.id&&item.sourceId===entry.sourceId&&item.revision>=entry.revision);
    if(latest&&created){setRange('pending');setSummaryRange('all');setFilters({});setProgressFilter('all');setWorkflowFilter('all');}
    if(detail===detailGeneration.current){
     if(latest){
      detailGeneration.current++;dirty.current=false;setDetailLoading(false);setCreating(false);setEditorItem(latest);setSelected(latest.requirement);
     }else closeDetail();
    }
   }
   verifiedSnapshot.current=snapshot;
   setDetailObservation({...next,at:snapshot.observedAt});
   setBinding(next);setPool(snapshot);setPublicOnly(false);setWritable(value.writable===true);setAvailability(value.writable===true?'':'当前仅可查看需求。');
  }catch{
   if(epoch!==generation.current)return;
   if(!sameScopeConfirmed)setDetailObservation(null);
   setPool(null);setWritable(false);setCheckingSave(false);setAvailability(readError);
  }finally{
   if(snapshotRead.current===request)snapshotRead.current=null;
  }
 },[closeDetail,closePrivate,scope]);
 useEffect(()=>{
  if(concealed){setPool(null);setDetailObservation(null);setWritable(false);setDetailLoading(false);setCheckingSave(false);return;}
  void reload();
  // Returning to this page can mount it and focus the window before the same read completes.
  const focus=()=>{if(!snapshotRead.current)void reload();};
  window.addEventListener('focus',focus);
  return()=>{
   generation.current++;
   snapshotRead.current?.abort();snapshotRead.current=null;
   detailGeneration.current++;activeBinding.current=null;verifiedSnapshot.current=null;pendingObservation.current=null;sessionRef.current?.invalidateBinding();
   window.removeEventListener('focus',focus);
  };
 },[concealed,reload]);
 useEffect(()=>{if(!navigationGuard)return;navigationGuard.current=mayDepart;return()=>{if(navigationGuard.current===mayDepart)navigationGuard.current=null;};},[navigationGuard,mayDepart]);
 useEffect(()=>{const unload=(event:BeforeUnloadEvent)=>{if(dirty.current||currentPhase.current==='saving'||currentPhase.current==='uncertain'){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);},[]);
 useEffect(()=>{
  if(mutation.phase!=='saved'||!mutation.observed||concealed||handledObservation.current===mutation.observed)return;
  const entry=mutation.observed;
  handledObservation.current=entry;
  pendingObservation.current={entry,created:mutation.savedMethod==='POST',detail:detailGeneration.current};
  setCheckingSave(true);
  void reload(true);
 },[concealed,mutation.phase,mutation.observed,mutation.savedMethod,reload]);
 const displayed=pool?.baseline??baseline,visible=useMemo(()=>({...displayed,requirements:pool?pool.items.map(item=>item.requirement):publicOnly?baseline.requirements:[]}),[displayed,pool,publicOnly]);
 const planning=useMemo(()=>new Map(pool?.items.map(item=>[item.id,item.fields])??[]),[pool]);
 const workflow=useMemo(()=>new Map(pool?.items.map(item=>[item.id,savedRequirementWorkflow(item)])??[]),[pool]);
 const observedAt=pool?.observedAt;
 const detailObservedAt=!concealed&&binding&&detailObservation&&
  binding.ownerId===detailObservation.ownerId&&binding.spaceId===detailObservation.spaceId&&
  (!scope||JSON.stringify([binding.ownerId,binding.spaceId])===scope)?detailObservation.at:null;
 const detailWorkflow=detailObservedAt===null?undefined:savedRequirementWorkflow(editorItem??undefined);
 const detailDelivery=selected&&detailObservedAt!==null
  ?requirementDelivery(selected,detailWorkflow,editorItem?.fields.body,detailObservedAt)
  :undefined;
 const delivery=useMemo(()=>new Map(visible.requirements.map(item=>[item.id,requirementDelivery(item,workflow.get(item.id),planning.get(item.id)?.body,observedAt)])),[visible,workflow,planning,observedAt]);
 const summary=useMemo(()=>{
  if(!pool)return null;
  const completed:RequirementItem[]=[],pending:RequirementItem[]=[];
  for(const item of pool.items){
   const complete=workflowState(item.id,workflow)==='done';
   (complete?completed:pending).push(item);
  }
  return {all:pool.items,completed,pending,observedAt:observedAt??''};
 },[pool,workflow,observedAt]);
 const rows=useMemo(()=>selectRequirements(visible,filters).filter(item=>{
  const evidence=delivery.get(item.id);
  const state=workflowState(item.id,workflow);
  const withinRange=range==='all'||(state==='done')===(range==='completed');
  return withinRange&&(progressFilter==='all'||evidence?.state===progressFilter)&&
   (publicOnly||workflowFilter==='all'||state===workflowFilter);
 }),[visible,filters,range,progressFilter,delivery,workflow,workflowFilter,publicOnly]);
 const open=useCallback((item:Requirement,trigger:HTMLButtonElement)=>{
  if(!mayDepart())return;dirty.current=false;opener.current=trigger;setExpanded(false);setSelected(item);setCreating(false);setEditorItem(null);
  const epoch=++detailGeneration.current;
  if(!activeBinding.current)return;
  const before=verifiedSnapshot.current?.items.find(row=>row.id===item.id);
  setDetailLoading(true);
  void fetchRequirementRead(item.id).then(async response=>{
   if(epoch!==detailGeneration.current)return;
   if(response.status===401||response.status===403){closePrivate(false,'当前账号不能读取本人需求，请恢复本人登录。');return;}
   if(response.status===404){closeDetail();return;}
   if(response.status!==200)throw Error();
   const value=await response.json();
   if(epoch!==detailGeneration.current)return;
   const entry=readRequirementItem(value.entry);
   const snapshot=verifiedSnapshot.current;
   const known=snapshot?snapshot.items.find(row=>row.id===item.id):before;
   if(entry.id!==item.id||entry.requirement.id!==item.id||snapshot&&!known||
      (known?.sourceId&&entry.sourceId&&known.sourceId!==entry.sourceId)){closeDetail();return;}
   const useKnown=known&&(known.revision>entry.revision||known.revision===entry.revision&&
    (known.requirement.version>entry.requirement.version||known!==before&&known.requirement.version===entry.requirement.version));
   const latest=useKnown?known:entry;
   setEditorItem(latest);setSelected(latest.requirement);
  }).catch(()=>{if(epoch===detailGeneration.current)setAvailability('需求详情读取失败，请刷新后重试。');}).finally(()=>{
   if(epoch===detailGeneration.current)setDetailLoading(false);
  });
 },[mayDepart,closeDetail,closePrivate]);
 const linkedRequirementOpened=useRef(false);
 useEffect(()=>{
  if(!pool||!binding||linkedRequirementOpened.current)return;
  const id=new URLSearchParams(window.location.search).get('requirement'),item=pool.items.find(item=>item.id===id);
  if(!item||!viewButton.current)return;linkedRequirementOpened.current=true;open(item.requirement,viewButton.current);
 },[pool,binding,open]);
 const newRequirement=(trigger:HTMLButtonElement)=>{if(!mayDepart())return;detailGeneration.current++;setDetailLoading(false);dirty.current=false;opener.current=trigger;setExpanded(false);setCreating(true);setEditorItem(null);setSelected(createPreview(emptyFields()));};
 const recover=()=>{const pending=mutation.pending;if(!pending)return;dirty.current=false;setCreating(pending.id===null);setEditorItem(pool?.items.find(item=>item.id===pending.id)??null);setSelected(pool?.items.find(item=>item.id===pending.id)?.requirement??createPreview(pending.body.fields));setExpanded(false);};
 const save=async(fields:RequirementFields)=>{if(concealed||!binding||!session||!writable||checkingSave||!creating&&!editorItem)return;try{await session.submit(makeRequirementCommand(binding,creating?null:editorItem!.id,fields,crypto.randomUUID(),editorItem?.revision,editorItem?.baselineBinding));}catch{setAvailability('请核对需求完整字段与计划日期。');}};

 const setFilter=(name:keyof RequirementFilters,value:string)=>setFilters(previous=>({...previous,[name]:value}));
 const showManagement=management||publicOnly;
 const toggleManagement=<Button ref={showManagement?undefined:viewButton} type="button" variant="ghost" onClick={()=>setManagement(!management)}>{management?'返回需求清单':'管理视图'}</Button>;
 const newDisabled=!writable||checkingSave||mutation.phase==='saving'||mutation.phase==='uncertain';
 return <>{!concealed&&<section className={styles.page} aria-label="需求池" data-requirements-page>
  <div className={styles.frame}>
  {showManagement?<div className={styles.controls}>
   <div className={styles.filters} role="search" aria-label="筛选需求">
    <label htmlFor="requirements-search">搜索需求<input id="requirements-search" type="search" placeholder="标题、编号或来源" value={filters.query??''} onChange={event=>setFilter('query',event.target.value)}/></label>
    <label>显示范围<select aria-label="显示范围" value={range} onChange={event=>setRange(event.target.value as SummaryRange)}>
     <option value="all">全部需求</option><option value="pending">未完成</option><option value="completed">已完成</option>
    </select></label>
    {!publicOnly&&<label className={styles.filterField}>推进状态
     <select aria-label="推进状态" value={workflowFilter} disabled={!pool} onChange={event=>setWorkflowFilter(event.target.value as WorkflowFilter)}>
      <option value="all">全部</option>
      {workflowFilterStates.map(state=><option key={state} value={state}>{workflowProgressLabels[state]}</option>)}
     </select>
    </label>}
    <label className={styles.filterField}>交付状态
     <select aria-label="交付状态" value={progressFilter} onChange={event=>setProgressFilter(event.target.value as DeliveryState|'all')}>
      <option value="all">全部</option>
      {Object.entries(deliveryLabels).map(([state,label])=><option key={state} value={state}>{label}</option>)}
     </select>
    </label>
    <details ref={filterDisclosure} className={styles.extraFilters} data-requirements-filters><summary>更多筛选</summary><div className={styles.extraFilterFields}><div className={styles.filterField}><label htmlFor="requirements-phase">阶段</label><select id="requirements-phase" value={filters.phase??'all'} onChange={event=>setFilter('phase',event.target.value)}><option value="all">全部阶段</option>{phases.map(phase=><option key={phase.id} value={phase.id}>{phase.title}</option>)}</select></div>
    <div className={styles.filterField}><label htmlFor="requirements-priority">优先级</label><select id="requirements-priority" value={filters.priority??'all'} onChange={event=>setFilter('priority',event.target.value)}><option value="all">全部优先级</option>{['P0','P1','P2','P3'].map(priority=><option key={priority}>{priority}</option>)}</select></div>
    <div className={styles.filterField}><label htmlFor="requirements-implementation">实现状态</label><select id="requirements-implementation" value={filters.implementation??'all'} onChange={event=>setFilter('implementation',event.target.value)}><option value="all">全部实现状态</option>{Object.entries(implementationLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>
    <div className={styles.filterField}><label htmlFor="requirements-acceptance">验收状态</label><select id="requirements-acceptance" value={filters.acceptance??'all'} onChange={event=>setFilter('acceptance',event.target.value)}><option value="all">全部验收状态</option>{Object.entries(acceptanceLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>
    </div></details>
   </div>
   <div className={styles.viewBar}>{view==='table'&&<label className={styles.grouping}>分组<select aria-label="表格分组" value={grouping} onChange={event=>setGrouping(event.target.value as RequirementGrouping)}><option value="none">不分组</option><option value="phase">阶段</option><option value="delivery">交付状态</option><option value="workflow">推进状态</option><option value="implementation">源码进度</option><option value="priority">优先级</option><option value="acceptance">验收状态</option></select></label>}<div className={styles.viewSwitch} role="group" aria-label="需求视图">{Object.entries(viewLabels).map(([key,label])=><button key={key} ref={view===key?viewButton:undefined} type="button" data-slot="requirements-view-switch" aria-pressed={view===key} aria-label={`${label}视图`} onClick={()=>chooseView(key as RequirementView)}>{label}</button>)}</div><p role="status" aria-live="polite">{rows.length} / {visible.requirements.length} 项</p><button type="button" className={styles.actionButton} onClick={()=>{void reload();}}>刷新需求</button><button type="button" className={`${styles.actionButton} ${styles.primaryAction}`} disabled={newDisabled} onClick={event=>newRequirement(event.currentTarget)}>新增需求</button>{!publicOnly&&toggleManagement}</div>
  </div>:<div className={styles.summaryControls}>
   {summary&&<div className={styles.summaryCounts} role="group" aria-label="需求统计">
    {(Object.keys(summaryLabels) as SummaryRange[]).map(key=><Button key={key} type="button" variant={summaryRange===key?'secondary':'outline'} aria-pressed={summaryRange===key} onClick={()=>setSummaryRange(key)}>
     <span>{summaryLabels[key]}</span><strong>{summary[key].length}</strong>
    </Button>)}
   </div>}
   <div className={styles.summaryActions}>{toggleManagement}</div>
   {summary?.all.length?<p className={styles.summaryActivityNote}>执行活动未核实</p>:null}
  </div>}
  {availability||mutation.error?<p className={styles.notice} role="status">{availability||mutation.error}</p>:null}
  {!showManagement&&availability===readError&&<div className={styles.summaryActions}><Button type="button" variant="outline" onClick={()=>{void reload();}}>刷新需求</Button></div>}
  {mutation.phase==='uncertain'?<div className={styles.recovery} role="status"><span>有未确认的需求保存，请保留原请求。</span><button type="button" onClick={recover} disabled={!mutation.pending}>查看原请求</button><button type="button" disabled={!mutation.pending||!writable} onClick={()=>{void session?.retry();}}>重试原请求并回读</button></div>:null}
  {showManagement?<div className={styles.view}>{view==='table'?<RequirementsTable rows={rows} grouping={grouping} phases={phases} planning={planning} workflow={workflow} delivery={delivery} onOpen={open}/>:view==='board'?<RequirementsBoard rows={rows} phases={phases} progressMode="delivery" workflow={workflow} delivery={delivery} onOpen={open}/>:<RequirementsGantt rows={rows} phases={phases} planning={planning} workflow={workflow} onOpen={open} onShowTable={()=>chooseView('table')}/>}</div>:
   summary&&<div className={styles.summaryList}>
    {summary[summaryRange].length?<ul aria-label="需求清单">{summary[summaryRange].map(row=>{
     const item=row.requirement;
     const numberId=`${summaryId}-${item.id}`;
     const {state,latest,action,updatedAt}=requirementRowProgress(row,summary.observedAt);
     return <li key={item.id}>
      <Button type="button" variant="ghost" aria-describedby={numberId} onClick={event=>open(item,event.currentTarget)}>{item.title}</Button>
      <p className={styles.summaryRowState}>
       <span id={numberId} className={styles.summaryRowId}>{item.id}</span><strong>{state}</strong>
       {updatedAt&&<span>更新时间 <time dateTime={updatedAt} title="北京时间">{formatDeliveryTime(updatedAt)}</time></span>}
      </p>
      {action&&<p className={styles.summaryRowEvidence}>{action.label}：{action.text}</p>}
      <p className={styles.summaryRowEvidence}>最近进展：
       {latest?.href?<a href={latest.href} target="_blank" rel="noreferrer">{latest.label}</a>:latest?.label??'暂无可核实的跟进'}
       {latest?.at&&<time dateTime={latest.at} title="北京时间">{formatDeliveryTime(latest.at)}</time>}
      </p>
     </li>;
    })}</ul>:
     <p className={styles.notice}>{summaryRange==='all'?'暂无需求。':summaryRange==='completed'?'暂无已完成需求。':'暂无未完成需求。'}</p>}
   </div>}
  </div>
 </section>}
  <RequirementDetail workflow={detailWorkflow} observedAt={detailObservedAt} concealed={concealed} editor={selected&&(creating||editorItem)?{editorId:creating?'new':editorItem!.id+':'+editorItem!.revision,savedAt:editorItem?.id===selected.id?editorItem.updatedAt:null,fields:mutation.phase==='uncertain'&&mutation.pending?mutation.pending.body.fields:creating?emptyFields():editorItem!.fields,phases,writable,busy:mutation.phase==='saving'||checkingSave,unknown:mutation.phase==='uncertain',error:mutation.error,conflict:editorItem?.baselineConflict??false,onSave:save,onDirty:value=>{dirty.current=value;},onRetry:()=>{void session?.retry();},onRefresh:()=>{if(selected&&opener.current)open(selected,opener.current);}}:undefined} loading={detailLoading} container={container} item={selected} delivery={detailDelivery} phaseTitle={phases.find(phase=>phase.id===selected?.roadmap?.phaseId)?.title??'未排阶段'} expanded={expanded} onExpandedChange={()=>setExpanded(value=>!value)} onClose={()=>{if(currentPhase.current==='saving')session?.cancel();if(currentPhase.current!=='uncertain'&&currentPhase.current!=='saving'&&!mayDepart())return;closeDetail();}} returnFocus={()=>{(opener.current?.isConnected?opener.current:viewButton.current)?.focus();}}/>
 </>;
}
