'use client';
import Link from 'next/link';
import {useCallback,useEffect,useMemo,useRef,useState,type MouseEvent,type ReactNode} from 'react';
import {Button} from '../ui-review/ui/button';
import {JournalAccessError,readJournalHistory,readJournalOriginal,rereadJournalTags,verifyJournalAccess,
 type JournalAccess,type JournalBinding,type JournalHistory,type JournalHistoryRow,type JournalOriginal,type JournalReference,type JournalTagGroup} from './history';
import {JournalCoveragePanel} from './coverage-panel';
import {JournalGallery} from './gallery';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
import {activityDate} from '../personal-daily/activity-review/activity.mjs';
import type {JournalPeriod} from './journal-period';
import {readJournalRoutine} from './routine';
import {personRecordHref,personRecordId,readLinkedPerson} from '../personal-people/journal-links';
import s from './history.module.css';

type TimelineRow={record:JournalHistoryRow;source:'diary'|'memos'};
type OpenTimelineOriginal=(event:MouseEvent<HTMLAnchorElement>,id:string,requireTopicAccess:boolean)=>void;
type JournalSnapshot=Awaited<ReturnType<typeof readJournalHistory>>&{memoPreviewsStale?:boolean};
const timelinePageSize=20;

function memoExcerpt(body:string){
 const compact=body.trim().replace(/\s+/g,' ');
 const excerpt=compact.match(/^.{0,160}/u)?.[0]??'';
 return excerpt.length<compact.length?excerpt.trimEnd()+'…':excerpt;
}

function withRecheckedAccess(snapshot:JournalSnapshot,access:JournalAccess):JournalSnapshot{
 if(!access.canReadTopics)return snapshot.canComposeMemo||snapshot.tagGroups!==null||snapshot.similarDays?.state!=='unauthorized'
  ?{...snapshot,canComposeMemo:false,tagGroups:null,similarDays:{state:'unauthorized'}}:snapshot;
 return !access.writable&&snapshot.canComposeMemo?{...snapshot,canComposeMemo:false}:snapshot;
}

function TimelineList({rows,label,moreLabel,onOpen}:{rows:TimelineRow[];label:string;moreLabel:string;onOpen:OpenTimelineOriginal}){
 const [limit,setLimit]=useState(timelinePageSize);
 return <>
  <ul className={s.matches} role="list" aria-label={label}>{rows.slice(0,limit).map(({record,source})=><li key={record.id}>
   <span className={s.date}>{record.occurredOn===null?'日期未知':<time dateTime={record.occurredOn}>{record.occurredOn}</time>}
    {' · '}{source==='memos'?'随手记':'日记'}</span>
   <a href={record.href} onClick={event=>onOpen(event,record.id,source==='memos')}>{record.title}</a>
  </li>)}</ul>
  {rows.length>limit&&<Button type="button" variant="outline" onClick={()=>setLimit(count=>count+timelinePageSize)}>{moreLabel}</Button>}
 </>;
}

function JournalTimeline({history,memos,topicsVerified,classificationPending,onOpen}:{
 history:JournalHistory;memos:JournalHistory;topicsVerified:boolean;classificationPending:boolean;onOpen:OpenTimelineOriginal;
}){
 const {dated,undated}=useMemo(()=>{
  const records:TimelineRow[]=[
   ...history.rows.map(record=>({record,source:'diary' as const})),
   ...(topicsVerified?memos.rows.map(record=>({record,source:'memos' as const})):[]),
  ];
  const sorted=records.toSorted((a,b)=>(b.record.occurredOn??'').localeCompare(a.record.occurredOn??'')||
   b.record.id.localeCompare(a.record.id));
  return {
   dated:sorted.filter(({record})=>record.occurredOn!==null&&record.occurredOn<=history.today),
   undated:sorted.filter(({record})=>record.occurredOn===null),
  };
 },[history,memos,topicsVerified]);
 return <section aria-labelledby="journal-timeline">
  <h3 id="journal-timeline">记录时间线</h3>
  <p className={s.meta}>按北京时间的记录日期倒序浏览，未到日期不列入。</p>
  {classificationPending&&<p className={s.meta}>部分记录的分类待核对，未列入时间线。</p>}
  {dated.length>0?<TimelineList rows={dated} label="按日期倒序的记录" moreLabel="显示更多记录" onOpen={onOpen}/>:
   <p role="status">当前库内没有已核对且有记录日期的日记或随手记。</p>}
  {undated.length>0&&<section aria-labelledby="journal-timeline-undated">
   <h4 id="journal-timeline-undated">日期未知的记录</h4>
   <TimelineList rows={undated} label="日期未知的记录" moreLabel="显示更多日期未知的记录" onOpen={onOpen}/>
  </section>}
 </section>;
}

export function JournalHistoryPanel({recordLink,onRecordLinkClose,onBeforeOpen,onComposeMemo,renderEditor,activityLink}:{
 recordLink:string|null;onRecordLinkClose:()=>void;onBeforeOpen?:()=>boolean;
 onComposeMemo?:(binding:JournalBinding)=>void;
 renderEditor?:(onSaved:()=>void,journalDay?:string,memoBinding?:JournalBinding)=>ReactNode;activityLink?:ReactNode;
}){
 const verified=useOwnerPageVerification(),hasPrivacyBoundary=verified!==null;
 const [snapshot,setSnapshot]=useState<JournalSnapshot|null>(null),[detail,setDetail]=useState<JournalOriginal|null>(null),[busy,setBusy]=useState(true),[error,setError]=useState('');
 const [browseView,setBrowseView]=useState<'calendar'|'timeline'|'gallery'>('calendar');
 const [period,setPeriod]=useState<JournalPeriod|null>(null);
 const [periodDate,setPeriodDate]=useState<string|null>(null);
 const [moreToday,setMoreToday]=useState(false);
 const [showHappened,setShowHappened]=useState(false);
 const [tagState,setTagState]=useState<'closed'|'checking'|'ready'|'unavailable'>('closed');
 const [tagId,setTagId]=useState('');
 const [tagLimit,setTagLimit]=useState(20);
 const [checkedTags,setCheckedTags]=useState<JournalTagGroup[]>([]);
 const tagCheck=useRef<AbortController|null>(null);
 const [returnPerson,setReturnPerson]=useState<{detail:JournalOriginal;id:string}|null>(null);
 const generation=useRef(0),guard=useRef(onBeforeOpen),originalHeading=useRef<HTMLHeadingElement>(null);guard.current=onBeforeOpen;
 const originalTrigger=useRef<HTMLAnchorElement|null>(null),returnFocus=useRef<HTMLElement|null>(null);
 const requestedRecord=useRef(recordLink);
 const memosHeading=useRef<HTMLHeadingElement>(null),journalHeading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{
  if(detail){originalHeading.current?.focus();return;}
  const target=returnFocus.current;
  returnFocus.current=null;
  if(!target?.isConnected)return;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest',inline:'nearest'});
 },[detail]);
 useEffect(()=>{
  const personal=detail?.current.personal;
  if(!detail||!snapshot||personal?.type!=='journal')return;
  const id=personRecordId(new URLSearchParams(window.location.search).get('person'));
  const pin=personal.links.people.find(link=>link.id===id);
  if(!pin)return;
  let active=true;
  void readLinkedPerson(pin,snapshot.binding).then(verified=>{
   if(active&&verified)setReturnPerson({detail,id:pin.id});
  });
  return()=>{active=false;};
 },[detail,snapshot]);
 const closeTags=useCallback(()=>{
  tagCheck.current?.abort();tagCheck.current=null;
  setTagState('closed');setTagId('');setTagLimit(20);setCheckedTags([]);
 },[]);
 const load=useCallback(async()=>{
  closeTags();
  originalTrigger.current=null;returnFocus.current=null;
  const token=++generation.current;setBusy(true);setError('');setSnapshot(null);setDetail(null);setPeriodDate(null);
  try{
   let result=await readJournalHistory(fetch,{includeSimilarDays:true});
   const id=requestedRecord.current;
   const reference=id?result.history.rows.find(row=>row.id===id):null;
   if(id&&!reference){
    if(token!==generation.current)return;
    setSnapshot(result);
    setError('日记已不在当前快照中，可从下方选择其他记录。');
    return;
   }
   const original=id?await readJournalOriginal(fetch,id,result.binding,reference!,{
    onAccess:access=>{result=withRecheckedAccess(result,access);},
   }):null;
   if(token!==generation.current)return;
   setSnapshot(result);
   setDetail(original);
  }catch(reason){if(token===generation.current)setError(reason instanceof Error?reason.message:'日记暂时无法读取，请重试。');}
  finally{if(token===generation.current)setBusy(false);}
 },[closeTags]);
 const hide=useCallback(()=>{
  closeTags();
  originalTrigger.current=null;returnFocus.current=null;
  generation.current++;setSnapshot(null);setDetail(null);setPeriodDate(null);setReturnPerson(null);setError('');setBusy(false);
 },[closeTags]);
 useEffect(()=>{
  const visibility=()=>{if(document.visibilityState==='hidden')hide();else if(!hasPrivacyBoundary)void load();};
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pagehide',hide);
  return()=>{hide();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pagehide',hide);};
 },[load,hide,hasPrivacyBoundary]);
 useEffect(()=>{
  if(requestedRecord.current===recordLink)return;
  requestedRecord.current=recordLink;
  if(verified!==false)void load();
 },[load,recordLink,verified]);
 useEffect(()=>{if(verified===false)hide();else void load();},[verified,hide,load]);
 const historyBinding=snapshot?.binding,loadedHistory=snapshot?.history;
 const applyAccess=useCallback((history:JournalHistory,access:JournalAccess)=>{
  setSnapshot(current=>current?.history===history?withRecheckedAccess(current,access):current);
 },[]);
 const verifySimilarDayTopics=useCallback(async(signal:AbortSignal)=>{
  if(!historyBinding||!loadedHistory)return;
  const token=generation.current;
  try{
   const access=await verifyJournalAccess(fetch,historyBinding,signal);
   if(signal.aborted||token!==generation.current)return;
   applyAccess(loadedHistory,access);
   return access.canReadTopics;
  }catch(reason){
   if(signal.aborted||token!==generation.current)return;
   if(!(reason instanceof JournalAccessError)||reason.kind!=='binding-invalid')throw reason;
   hide();
   setError(reason.message);
  }
 },[historyBinding,loadedHistory,applyAccess,hide]);
 async function open(event:MouseEvent<HTMLAnchorElement>,id:string,requireTopicAccess=false,topic?:JournalReference){
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();if(busy||!snapshot||guard.current?.()===false)return;
  const trigger=event.currentTarget;
  const token=++generation.current;setBusy(true);setError('');setDetail(null);
  try{
   const reference=snapshot.history.rows.find(row=>row.id===id);
   if(!reference)throw Error('日记已不在当前快照中，请重新读取历史。');
   const original=await readJournalOriginal(fetch,id,snapshot.binding,reference,{requireTopicAccess,topic,
    onAccess:access=>{if(token===generation.current)applyAccess(snapshot.history,access);},
   });
   if(token===generation.current){
    originalTrigger.current=trigger;setDetail(original);
   }
  }
  catch(reason){
   if(token!==generation.current)return;
   if(reason instanceof JournalAccessError&&reason.kind==='topic-stale'){
    setSnapshot(current=>current?.history===snapshot.history?{...current,memoPreviewsStale:true}:current);
    setTagState('unavailable');setCheckedTags([]);
   }else if(!(reason instanceof JournalAccessError&&reason.kind==='topic-denied')){
    setSnapshot(null);setPeriodDate(null);
   }
   setError(reason instanceof Error?reason.message:'原文暂时无法读取，请重试。');
  }
  finally{if(token===generation.current)setBusy(false);}
 }
 async function toggleTags(){
  if(tagState!=='closed'){closeTags();return;}
  if(!snapshot?.tagGroups||verified===false)return;
  const controller=new AbortController();
  tagCheck.current=controller;
  setTagState('checking');
  try{
   const tags=await rereadJournalTags(fetch,snapshot.binding,snapshot.tagGroups,controller.signal,access=>{
    if(!controller.signal.aborted&&tagCheck.current===controller)applyAccess(snapshot.history,access);
   });
   if(controller.signal.aborted||tagCheck.current!==controller)return;
   setCheckedTags(tags??[]);setTagState(tags?'ready':'unavailable');
  }catch(reason){
   if(controller.signal.aborted||tagCheck.current!==controller)return;
   if(reason instanceof JournalAccessError&&reason.kind==='binding-invalid'){
    hide();setError(reason.message);
   }else setTagState('unavailable');
  }
 }
 const history=snapshot?.sources.diary,memos=snapshot?.sources.memos;
 const today=history?.rows.filter(row=>row.occurredOn===history.today)??[];
 const todayHappened=showHappened?today.flatMap(row=>{
  const happened=readJournalRoutine(row.text)?.happened;
  return happened?[{row,happened}]:[];
 }):[];
 const recentMemos=memos?.rows.filter(row=>row.occurredOn===null||row.occurredOn<=memos.today)
  .toSorted((a,b)=>(b.occurredOn??'').localeCompare(a.occurredOn??''))??[];
 const activityDay=activityDate(detail?.current.occurredOn);
 const todayList=(rows:typeof today)=><ul className={s.titles}>{rows.map(row=>
  <li key={row.id}><a href={row.href} onClick={event=>void open(event,row.id)}>{row.title}</a></li>
 )}</ul>;
 const memoListOptions={showMemoExcerpts:verified!==false&&!!snapshot&&snapshot.tagGroups!==null&&!snapshot.memoPreviewsStale};
 const datedList=(rows:typeof today,{topic,showMemoExcerpts=false}:{topic?:JournalReference;showMemoExcerpts?:boolean}={})=>
  <ul className={s.matches}>{rows.map(row=>{
   const excerpt=showMemoExcerpts?memoExcerpt(row.text):'';
   return <li key={row.id}>
    <span className={s.date}>{row.occurredOn??'日期未知'}</span><a href={row.href} onClick={event=>void open(event,row.id,!!topic,topic)}>{row.title}</a>
    {excerpt&&<p className={s.memoExcerpt}>{excerpt}</p>}
   </li>;
  })}</ul>;
 const visibleTags=tagState==='ready'&&verified!==false&&snapshot?.tagGroups?checkedTags:null;
 const selectedTag=visibleTags?.find(group=>group.id===tagId);
 const tagNames=new Map<string,number>();
 for(const tag of visibleTags??[])tagNames.set(tag.title,(tagNames.get(tag.title)??0)+1);
 const memoDetail=!!detail&&!!memos?.rows.some(row=>row.id===detail.entry.id);
 const detailLabel=memoDetail?'随手记原文':snapshot?.sources.unclassified.some(row=>row.id===detail?.entry.id)?'记录原文':'日记原文';
 const routine=detail&&detailLabel==='日记原文'?readJournalRoutine(detail.current.text):null;
 function closeOriginal(){
  generation.current++;
  const trigger=originalTrigger.current;
  returnFocus.current=trigger?.isConnected&&trigger.getClientRects().length
   ?trigger:memoDetail?memosHeading.current:journalHeading.current;
  originalTrigger.current=null;
  requestedRecord.current=null;
  onRecordLinkClose();
  setDetail(null);setReturnPerson(null);setBusy(false);
 }
 const original=detail&&<article className={s.original} aria-label={detailLabel}>
  <div className={s.heading}>
   <h3 ref={originalHeading} tabIndex={-1}>{detailLabel}</h3>
   <Button type="button" variant="ghost" onClick={closeOriginal}>关闭原文</Button>
  </div>
  <p><strong>{detail.current.title}</strong> · {detail.current.occurredOn??'记录日期未知'} · 当前版本 {detail.entry.revision}</p>
  {memoDetail&&<p className={s.meta}>来源：LifeOS 本人记录 · 已核对关联主题</p>}
  {activityDay&&<Link href={'/personal/activity?date='+activityDay} prefetch={false} onNavigate={event=>{if(guard.current?.()===false)event.preventDefault();}}>查看当天活动</Link>}
  {returnPerson?.detail===detail&&<Link href={personRecordHref(returnPerson.id)} prefetch={false} onNavigate={event=>{if(guard.current?.()===false)event.preventDefault();}}>返回关联人物</Link>}
  {routine?<>
   <dl className={s.routine} aria-label="日记回顾">
    <div><dt>计划</dt><dd>{routine.plan||'这篇日记没有填写计划。'}</dd></div>
    <div><dt>发生（日记里写下的）</dt><dd>{routine.happened||'这篇日记没有填写发生事项。'}</dd></div>
    <div><dt>总结</dt><dd>{routine.summary||'这篇日记没有手写总结。'}</dd></div>
   </dl>
   <details><summary>查看当前原文</summary><p className={s.body}>{detail.current.text}</p></details>
  </>:<p className={s.body}>{detail.current.text}</p>}
  {detail.original.text!==detail.current.text&&<details><summary>最初保存的原文</summary><p className={s.body}>{detail.original.text}</p></details>}
  <details><summary>来源与已读取版本</summary><p className={s.identifier}>记录 ID：{detail.entry.id}<br/>来源 ID：{detail.entry.source.id}</p><p>已读取 {detail.history.length} 个版本。{detail.historyTruncated?'版本历史有读取上限，不代表完整历史。':'本次版本历史未截断。'}</p></details>
 </article>;
 return <>
  <section className={s.panel} aria-labelledby="records-memos">
   <div className={s.heading}><h2 id="records-memos" ref={memosHeading} tabIndex={-1}>Memos</h2>
    <div className={s.headingActions}>
     {verified!==false&&snapshot?.canComposeMemo&&onComposeMemo&&
      <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" onClick={()=>onComposeMemo(snapshot.binding)}>新增随手记</Button>}
     {activityLink}
     {verified!==false&&snapshot&&(snapshot.tagGroups!==null||tagState!=='closed')&&
      <Button type="button" size="xs" variant="link" className={s.tagAction} aria-expanded={tagState!=='closed'} onClick={()=>void toggleTags()}>按标签查找</Button>}
    </div>
   </div>
   {verified!==false&&snapshot&&tagState!=='closed'&&<section aria-label="已核验的记录标签">
    {tagState==='checking'?<p role="status">正在核对记录标签…</p>:!visibleTags?<p role="status">当前无法核对记录标签。</p>:
     visibleTags.length>0?<label className={s.tagPicker}>标签
      <select aria-label="标签" value={tagId} onChange={event=>{setTagId(event.target.value);setTagLimit(20);}}><option value="">选择标签</option>
       {visibleTags.map(tag=><option key={tag.id} value={tag.id}>{tag.title}{(tagNames.get(tag.title)??0)>1?' · '+tag.id.slice(-8):''}（{tag.rows.length} 条）</option>)}
      </select>
     </label>:<p className={s.meta}>当前记录还没有已核验的标签。</p>}
    {selectedTag&&<>
     {datedList(selectedTag.rows.slice(0,tagLimit),{topic:selectedTag})}
     {selectedTag.rows.length>tagLimit&&<Button type="button" variant="outline" onClick={()=>setTagLimit(limit=>limit+20)}>显示更多匹配记录</Button>}
    </>}
   </section>}
   {recentMemos.length>0?datedList(recentMemos.slice(0,3),memoListOptions):<p className={s.meta} role="status">{busy?'正在读取随手记…':!memos?'随手记暂时无法核对。':snapshot?.sources.unclassified.length?'部分记录分类待核对。':'当前库内暂无已核对的随手记或思考。'}</p>}
   {recentMemos.length>3&&<details className={s.disclosure}><summary>更多随手记</summary>{datedList(recentMemos.slice(3),memoListOptions)}</details>}
   {memoDetail&&original}
  </section>
  <section className={s.panel} aria-labelledby="records-journal">
   <div className={s.heading}>
    <div><h2 id="records-journal" ref={journalHeading} tabIndex={-1}>日记</h2>{history&&<p className={s.meta}>北京时间 {history.today}</p>}</div>
    <Button variant="outline" disabled={busy} onClick={()=>void load()}>重新读取历史</Button>
   </div>
   {busy&&<p role="status">正在核对日记与服务器日期…</p>}
   {error&&<p role="alert" className={s.error}>{error}</p>}
   {renderEditor?.(()=>void load(),history?.today,snapshot?.canComposeMemo?snapshot.binding:undefined)}
   <details className={s.disclosure} open={showHappened} onToggle={event=>setShowHappened(event.currentTarget.open)}><summary>查看日记里写下的发生事项</summary>
    {showHappened&&<>
    <p className={s.meta}>仅显示本人写在当天日记「发生」段落里的内容。</p>
    {!history?<p className={s.meta}>当天日记暂未核对。</p>:todayHappened.length>0?<ul className={s.titles}>{todayHappened.map(({row,happened})=><li key={row.id}>
     <a href={row.href} onClick={event=>void open(event,row.id)}>{row.title}</a><p className={s.body}>{happened}</p>
    </li>)}</ul>:<p className={s.meta}>当天日记中暂无已填写的「发生」段落。</p>}
    </>}
   </details>
   {history&&(today.length>0
    ? <section aria-label="今天的日记">{todayList(today.slice(0,3))}
      {today.length>3&&<details className={s.disclosure} open={moreToday} onToggle={event=>setMoreToday(event.currentTarget.open)}><summary>其余 {today.length-3} 条当天日记</summary>{moreToday&&todayList(today.slice(3))}</details>}
     </section>
    : <p className={s.meta}>当前库内没有当天日记。</p>)}
   {!memoDetail&&original}
   <details className={s.disclosure}><summary>历史上的今天</summary><section aria-label="历史上的今天">
    {!!memos?.matches.length&&<><h3>Memos</h3>{datedList(memos.matches)}</>}
    {history&&(history.matches.length
     ? <><h3>日记</h3>{datedList(history.matches)}</>
     : <p>当前记录库没有过去年份同月同日的日记。</p>)}
   </section></details>
  </section>
  <section className={s.panel} aria-labelledby="records-periods">
   <div className={s.heading}><h2 id="records-periods">周期回顾</h2><div className={s.headingActions}>
    <div className={s.actions} role="group" aria-label="记录浏览方式">
     <Button type="button" variant="outline" aria-pressed={browseView==='calendar'}
      onClick={()=>{setBrowseView('calendar');setPeriod(previous=>previous??'month');}}>日历</Button>
     <Button type="button" variant="outline" aria-pressed={browseView==='timeline'} disabled={!snapshot||verified===false} onClick={()=>setBrowseView('timeline')}>时间线</Button>
     <Button type="button" variant="outline" aria-pressed={browseView==='gallery'} disabled={!history||verified===false} onClick={()=>setBrowseView('gallery')}>画廊</Button>
    </div>
    {browseView==='calendar'&&<div className={s.actions} role="group" aria-label="时间维度">
     {(['day','week','month','quarter','year'] as const).map((grain,index)=><Button key={grain} type="button" variant="outline"
      aria-pressed={period===grain} disabled={!history} onClick={()=>setPeriod(period===grain?null:grain)}>{['日','周','月','季度','年'][index]}</Button>)}
    </div>}
   </div></div>
   {browseView==='timeline'?(verified!==false&&snapshot&&<JournalTimeline history={snapshot.sources.diary} memos={snapshot.sources.memos}
    topicsVerified={snapshot.tagGroups!==null} classificationPending={snapshot.sources.unclassified.length>0||
     snapshot.tagGroups===null&&snapshot.sources.memos.rows.length>0} onOpen={open}/>):
    browseView==='calendar'&&period&&history&&memos&&<JournalCoveragePanel period={period} onPeriodChange={setPeriod} date={periodDate??history.today} onDateChange={setPeriodDate} history={history} memos={memos} similarDays={snapshot?.similarDays??null} onVerifyTopics={verifySimilarDayTopics} onOpen={open}/>}
   <JournalGallery history={browseView==='gallery'&&verified!==false?history:undefined}
    scope={snapshot?JSON.stringify(snapshot.binding):null} onOpen={open}/>
   {!!snapshot?.sources.unclassified.length&&<details className={s.disclosure}><summary>分类待核对（{snapshot.sources.unclassified.length}）</summary>{datedList(snapshot.sources.unclassified)}</details>}
  </section>
 </>;
}
