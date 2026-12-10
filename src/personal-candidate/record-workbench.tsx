'use client';
import Link from 'next/link';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {useTable,type ColumnDef} from '@tanstack/react-table';
import {DataGrid,DataGridContainer,dataGridFeatures} from '../ui-review/reui/data-grid';
import {DataGridTableVirtual} from '../ui-review/reui/data-grid-table-virtual';
import {Dialog,DialogContent,DialogTitle,DialogDescription} from '../ui-review/ui/dialog';
import {Button} from '../ui-review/ui/button';
import {Input} from '../ui-review/ui/input';
import type {PublicEntry} from '../platform/contracts';
import {normalizePersonalFields,type JournalPersonal,type PersonalReference} from './business';
import {makePersonalCommand,PersonalMutationSession,type PersonalBinding,type PersonalState} from './client';
import {ownerRecord,recordFields,type RecordModule,type RecordFields} from './record-model';
import {RelationFields} from './relation-fields';
import {useOwnerPageVerification} from './privacy';
import {type PersonPersonal} from '../personal-people/model';
import {PersonFields} from '../personal-people/PersonFields';
import {personSummary,projectPeopleEntries} from '../personal-people/projection';
import {projectRelatedJournals,type RelatedJournals} from '../personal-people/journal-links';
import {PeopleOverview} from '../personal-people/PeopleOverview';
import {HealthFields} from '../personal-health/fields';
import type {HealthPersonal,HealthPersonalFields} from '../personal-health/domain';
import {bodySectionSummary,emptyHealthFields,healthSummary,healthKindLabels,type BodySection} from '../personal-health/presentation';
import {ExerciseRecordFilters} from '../personal-health/record-filters';
import {matchesExerciseRecord} from '../personal-health/record-filter';
import {BodyOriginalsLink,BodySectionNav,bodySectionHref,closeHealthHistoryRecord,CompactHealthRow,compactHealthVirtualizerOptions,followHealthLink,healthHistoryRecord,pushHealthHistoryRecord,HealthMetricOptions,HealthSectionNav,HealthSourceNote,HealthViewControls,useHealthBrowse} from '../personal-health/sections';
import {projectHealthTrend,selectCircumferenceTrend,type HealthMetric} from '../personal-health/projection';
import {TrainingCalendar} from '../personal-health/xunji-log/calendar';
import {HealthTrendView} from '../personal-health/trend';
import {emptyMediaPersonal,isExtendedMediaPersonal,type MediaPersonalFields,type MediaPersonal} from '../personal-media/domain';
import {MediaFields} from '../personal-media/MediaFields';
import {MediaBoard} from '../personal-media/MediaBoard';
import {MediaGallery} from '../personal-media/gallery';
import {isNovelTopic,matchesMediaBrowse,mediaBrowseGroups,mediaSummary,type MediaBrowseFilter} from '../personal-media/projection';
import {careerKinds,type CareerPersonalFields,type CareerPersonal} from '../personal-career/domain';
import {CareerFields} from '../personal-career/CareerFields';
import {CareerBoard} from '../personal-career/CareerBoard';
import {CareerMatch} from '../personal-career/CareerMatch';
import {ResumePreview} from '../personal-career/ResumePreview';
import {careerSummary} from '../personal-career/projection';
import {emptyPortfolioPersonal,portfolioKinds,type PortfolioKind,type PortfolioPersonalFields,type PersonalPortfolio} from '../personal-portfolio/model';
import {PortfolioFields} from '../personal-portfolio/fields';
import {PortfolioOverview} from '../personal-portfolio/overview';
import {portfolioSummary,portfolioKindLabels} from '../personal-portfolio/projection';
import {recordModuleLabels as labels,recordModuleDescriptions,emptyRecordFields,recordModuleEnabled,recordStageFields,initialRecordView,type CareerSection,type RecordView} from './record-modules';
import s from './record-workbench.module.css';
import type {PersonalType} from './config';
import {journalRoutineTemplate,readJournalRoutine} from '../personal-journal/routine';
import {memoTopicNames} from '../personal-journal/memo-topics';
import {forgetConfirmedJournalDraft,isJournalDraftCommandKey,journalDraftCommandKey,listJournalDrafts,retainJournalDraft,
 forgetJournalDraft,type JournalComposerDraft} from '../personal-journal/composer-drafts';
const recordLabels={todo:'待办',journal:'日记',project:'项目',domain:'领域',topic:'主题',calendar:'日程',health:'健康',person:'人物',media:'书影音',career:'职业记录',portfolio:'账户资产投资',cooking:'做饭',article:'文章'};
const zone=()=>{try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';}catch{return'UTC';}};
const emptyLinks=()=>({project:null,domain:null,topics:[],people:[]});
const fresh=(type:RecordModule,kind?:PortfolioKind)=>emptyRecordFields(type,zone(),kind);
const emptyOptions=():Record<string,PublicEntry[]>=>({project:[],domain:[],topic:[],person:[],career:[],portfolio:[]});
type Status=PersonalBinding&{writable:boolean;storageVerified:true;allowedTypes:string[];healthEnabled:boolean;peopleEnabled:boolean;mediaEnabled:boolean;careerEnabled:boolean;portfolioEnabled:boolean};
const keyOf=(v:PersonalBinding)=>JSON.stringify([v.ownerId,v.spaceId]);
const journalAutosaveDelayMs=1200;
class PersonalReadError extends Error{
 constructor(readonly status:number,message:string,readonly code?:unknown){super(message);}
}
function healthAccessDenied(status:number,code?:unknown){
 return status===401||status===403||(status===400&&code==='PERSONAL_TYPE_DENIED');
}
async function json(path:string,signal?:AbortSignal){
 const response=await fetch('/api/platform/personal/'+path,{credentials:'same-origin',cache:'no-store',signal});
 const value=await response.json().catch(error=>{if(response.ok)throw error;return null;});
 if(!response.ok)throw new PersonalReadError(response.status,value?.error?.message||'读取未完成，请重试。',value?.error?.code);
 return value;
}
function readStatus(v:unknown):Status{const value=v as Status;if(!value||typeof value.ownerId!=='string'||typeof value.spaceId!=='string'||value.storageVerified!==true||!Array.isArray(value.allowedTypes))throw Error('本人空间尚未就绪。');return {...value,writable:value.writable===true};}
function canWriteThought(status:Status|null){
 return status?.writable===true&&status.allowedTypes.includes('journal')&&status.allowedTypes.includes('topic');
}
function existingThoughtTopics(entries:PublicEntry[],spaceId:string){
 return entries.flatMap(entry=>{
  try{
   const topic=ownerRecord(entry,'topic',spaceId);
   const title=recordFields(topic,'topic').title;
   if(!memoTopicNames.some(name=>name===title))return [];
   return [{pin:{id:topic.id,sourceId:topic.source.id,revision:topic.revision},title}];
  }catch{return [];}
 });
}
const thoughtTopicKey=(pin:PersonalReference)=>JSON.stringify([pin.id,pin.sourceId,pin.revision]);
function thoughtTitleFromBody(body:string){
 const firstLine=body.split(/\r\n|[\r\n\u2028\u2029]/u).find(line=>line.trim());
 return firstLine?.trim().replace(/\s+/gu,' ').slice(0,240).replace(/[\uD800-\uDBFF]$/u,'').trimEnd()??'';
}
async function readThoughtTopicSnapshot(spaceId:string,read=json):Promise<PublicEntry[]>{
 const snapshot=await read('topic/snapshot');
 if(snapshot.scope!=='full-current-snapshot'||snapshot.truncated!==false||!Array.isArray(snapshot.items)||
  snapshot.total!==snapshot.items.length||snapshot.items.length>10000)throw Error();
 const topics=snapshot.items.map((entry:unknown)=>ownerRecord(entry,'topic',spaceId));
 if(new Set(topics.map((entry:PublicEntry)=>entry.id)).size!==topics.length)throw Error();
 return topics;
}
export function PersonalRecordWorkbench({type,navigationGuard,allowNavigationDuringRefresh=false,linkedPersonId,careerSection,writeJournal,journalDay,onJournalSaved,composeThought=false,onThoughtLaunch,thoughtPopup}:{type:RecordModule;allowNavigationDuringRefresh?:boolean;linkedPersonId?:string;careerSection?:CareerSection;writeJournal?:boolean;journalDay?:string;onJournalSaved?:()=>void;composeThought?:boolean;onThoughtLaunch?:()=>void;thoughtPopup?:{scope:string;onDismiss:()=>void;assistant?:{active:boolean;fields:{title:string;body:string;date:string|null};key:string}};navigationGuard?:{current:(()=>boolean)|null}}){
 const title=labels[careerSection??type];
 const awaitingJournalDay=writeJournal===true&&!journalDay;
 const pageVerified=useOwnerPageVerification();
 const assistant=thoughtPopup?.assistant;
 const verified=assistant?.active===false?false:pageVerified,hasPrivacyBoundary=pageVerified!==null;
 const [status,setStatus]=useState<Status|null>(null),[entries,setEntries]=useState<PublicEntry[]>([]),[options,setOptions]=useState<Record<string,PublicEntry[]>>(emptyOptions),[search,setSearch]=useState(''),[view,setView]=useState<RecordView>(()=>initialRecordView(type,careerSection)),[resumeId,setResumeId]=useState('');
 const [relatedJournals,setRelatedJournals]=useState<RelatedJournals|null>(null),[linkedProfile,setLinkedProfile]=useState(linkedPersonId);
 const [mediaKind,setMediaKind]=useState<MediaBrowseFilter>('all');
 const [editor,setEditor]=useState<{entry:PublicEntry|null;fields:RecordFields;initial:string;fromNovelShelf?:boolean;thought?:true;thoughtNeedsReview?:boolean;thoughtNeedsAuthorization?:boolean;localDraftId?:string;localDraftRevision?:number;localDraftRetentionFailed?:boolean}|null>(null),[history,setHistory]=useState<PublicEntry[]>([]),[mutation,setMutation]=useState<PersonalState|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [localDrafts,setLocalDrafts]=useState<JournalComposerDraft[]>([]);
 const [localDraftError,setLocalDraftError]=useState('');
 const manualJournalDrafts=type==='journal'&&writeJournal===true&&!assistant;
 const draftCache=useRef<{scope:string;editor:NonNullable<typeof editor>;history:PublicEntry[];bodySection?:BodySection}|null>(null);
 const root=useRef<HTMLDivElement>(null),journalBody=useRef<HTMLTextAreaElement>(null),session=useRef<PersonalMutationSession|null>(null),current=useRef<Status|null>(null),generation=useRef(0),editorRef=useRef(editor),busyRef=useRef(false);editorRef.current=editor;busyRef.current=busy;
 const editorTrigger=useRef<HTMLButtonElement|null>(null);
 const health=useHealthBrowse(type==='health',root);
 const healthDetail=useRef<{id:string;scope:string;url:string;bodySection:BodySection|null}|null>(null);
 const healthTrigger=useRef<string|null>(null),healthClosePending=useRef(false);
 const [healthHistoryUnavailable,setHealthHistoryUnavailable]=useState(false);
 const [bodyFocus,setBodyFocus]=useState<{id:string;section:BodySection}|null>(null);
 const bodyLanding=type==='health'&&health.section==='body'&&!health.bodySection&&!health.bodyOriginals;
 const compactHealth=type==='health'&&(health.compact||health.bodySection==='circumference');
 const bodyScroll=useRef<Partial<Record<BodySection,{top:number;rowId?:string;offset:number}>>>({});
 const restoringBodyScroll=useRef(false),bodyGrid=useRef<HTMLDivElement>(null);
 const bodySection=health.bodySection;
 useLayoutEffect(()=>{
  if(!bodySection||health.view!=='table'||!status)return;
  const position=bodyScroll.current[bodySection];
  if(!position?.rowId)return;
  const viewport=bodyGrid.current?.querySelector<HTMLElement>('[data-slot="data-grid-table-viewport"]');
  if(!viewport)return;
  const selector='[data-row-id="'+CSS.escape(position.rowId)+'"]';
  restoringBodyScroll.current=true;
  let frame=0,attempts=0,previous:number|undefined;
  const stop=()=>{
   cancelAnimationFrame(frame);
   restoringBodyScroll.current=false;
  };
  const restore=()=>{
   const row=viewport.querySelector<HTMLElement>(selector);
   if(row){
    const offset=row.getBoundingClientRect().top-viewport.getBoundingClientRect().top;
    const delta=offset-position.offset;
    if(Math.abs(delta)<=1&&previous===offset){stop();return;}
    if(Math.abs(delta)>1)viewport.scrollTop+=delta;
    previous=offset;
   }
   if(++attempts<8)frame=requestAnimationFrame(restore);
   else stop();
  };
  frame=requestAnimationFrame(restore);
  viewport.addEventListener('wheel',stop,{once:true,passive:true});
  viewport.addEventListener('pointerdown',stop,{once:true,passive:true});
  viewport.addEventListener('keydown',stop,{once:true});
  return()=>{
   stop();
   viewport.removeEventListener('wheel',stop);
   viewport.removeEventListener('pointerdown',stop);
   viewport.removeEventListener('keydown',stop);
  };
 },[bodySection,health.view,compactHealth,!!status]);
 const [journalAutosave,setJournalAutosave]=useState(false),[journalComposing,setJournalComposing]=useState(false),[journalSaveNotice,setJournalSaveNotice]=useState('');
 const autosaveTimer=useRef<number|undefined>(undefined),verifiedRef=useRef(verified);
 const journalSelection=useRef<{field:HTMLTextAreaElement;entryId:string;start:number;end:number;direction:'forward'|'backward'|'none'}|null>(null);
 verifiedRef.current=verified;
 const assistantIsActive=()=>!assistant||verifiedRef.current!==false&&document.visibilityState!=='hidden';
 const journalRevisionChanged=type==='journal'&&!!editor?.entry&&
  entries.some(row=>row.id===editor.entry?.id&&row.revision>(editor.entry?.revision??0));
 function cancelAutosaveTimer(){window.clearTimeout(autosaveTimer.current);autosaveTimer.current=undefined;}
 function resetJournalAutosave(){cancelAutosaveTimer();journalSelection.current=null;setJournalAutosave(false);setJournalComposing(false);setJournalSaveNotice('');}
 const currentDraft=()=>editorRef.current??(type==='journal'?draftCache.current?.editor:null);
 const activeDraft=currentDraft();
 const dirty=!!activeDraft&&JSON.stringify(activeDraft.fields)!==activeDraft.initial,blocked=busy||mutation?.phase==='saving'||mutation?.phase==='uncertain';
 const thoughtRequested=writeJournal===true&&composeThought;
 const thoughtLaunched=useRef(false);
 const thoughtAllowed=canWriteThought(status);
 const thoughtActive=thoughtRequested||editor?.thought===true;
 const thoughtTopics=useMemo(()=>thoughtActive&&thoughtAllowed&&status
  ?existingThoughtTopics(options.topic,status.spaceId):[],[thoughtActive,thoughtAllowed,status,options.topic]);
 const initialThoughtTopic=thoughtTopics.find(item=>item.title==='思考')??thoughtTopics[0];
 const thoughtPin=editor?.thought&&editor.fields.personal?.type==='journal'?editor.fields.personal.links.topics[0]:null;
 const thoughtSelection=thoughtPin?thoughtTopicKey(thoughtPin):'';
 const thoughtSaveReady=thoughtAllowed&&!editor?.thoughtNeedsReview&&thoughtTopics.some(item=>thoughtTopicKey(item.pin)===thoughtSelection);
 const optionalThoughtTitle=manualJournalDrafts&&editor?.thought===true;
 const thoughtTitlePreview=optionalThoughtTitle&&!editor.fields.title.trim()?thoughtTitleFromBody(editor.fields.text):'';
 useEffect(()=>{
  if(!thoughtRequested){thoughtLaunched.current=false;return;}
  if(thoughtLaunched.current||blocked||verified===false||(!assistant&&!journalDay)||!thoughtAllowed||editorRef.current)return;
  thoughtLaunched.current=true;
  const fields:RecordFields={title:assistant?.fields.title??'',text:assistant?.fields.body??'',occurredOn:assistant?.fields.date??journalDay??null,personal:{type:'journal',
   links:{...emptyLinks(),topics:initialThoughtTopic?[initialThoughtTopic.pin]:[]}}};
  setEditor({entry:null,fields,initial:JSON.stringify(fields),thought:true,
   ...(!assistant?{localDraftId:crypto.randomUUID()}:{})});
  setHistory([]);
  setNotice('');
  onThoughtLaunch?.();
 },[thoughtRequested,blocked,verified,journalDay,thoughtAllowed,initialThoughtTopic,onThoughtLaunch,assistant?.fields]);
 useLayoutEffect(()=>{
  const selection=journalSelection.current;
  if(!selection||blocked)return;
  journalSelection.current=null;
  const {field,entryId,start,end,direction}=selection;
  const focused=document.activeElement;
  // Radix can park focus on the dialog while its fieldset is disabled.
  const focusParked=focused===document.body||focused===field.closest('[role="dialog"]');
  if(verified!==true||document.visibilityState!=='visible'||editor?.entry?.id!==entryId||
   journalBody.current!==field||field.matches(':disabled')||(!focusParked&&focused!==field))return;
  field.focus({preventScroll:true});
  field.setSelectionRange(start,end,direction);
 },[blocked,editor,verified]);
 // Hosted traversal may cancel a passive refresh. Detail reads and mutations still own the guard.
 const refreshing=useRef(false);
 const refreshRequest=useRef<AbortController|null>(null);
 function updateLocalDrafts(binding:PersonalBinding){
  try{setLocalDrafts(listJournalDrafts(window.sessionStorage,binding));setLocalDraftError('');}
  catch{setLocalDrafts([]);setLocalDraftError('本标签页的草稿暂时无法读取。');}
 }
 function retainLocalDraft(draft:NonNullable<typeof editor>){
  const binding=current.current;
  if(!draft.localDraftId||!binding?.writable||verifiedRef.current===false)return undefined;
  try{
   const saved=retainJournalDraft(window.sessionStorage,binding,{id:draft.localDraftId,
    kind:draft.thought?'thought':'journal',fields:draft.fields});
   if(editorRef.current===draft&&(draft.localDraftRevision!==saved.revision||draft.localDraftRetentionFailed)){
    const restored={...draft,localDraftRevision:saved.revision,localDraftRetentionFailed:false};
    editorRef.current=restored;
    setEditor(restored);
   }
   setLocalDraftError('');
   return saved;
  }catch{
   setLocalDraftError(draft.localDraftRevision?'暂时无法更新草稿。请保留本页再试。':'本标签页的草稿未能保留。请保持原页，或直接保存记录。');
   return undefined;
  }
 }
 function resumeLocalDraft(draft:JournalComposerDraft){
  if(!status?.writable||!current.current||keyOf(current.current)!==keyOf(status)||
   verified===false||blocked||!leave()||(draft.kind==='thought'&&!thoughtAllowed))return;
  setEditor({entry:null,fields:draft.fields,initial:JSON.stringify(draft.fields),localDraftId:draft.id,
   localDraftRevision:draft.revision,...(draft.kind==='thought'?{thought:true}:{})});
  setHistory([]);
  setNotice('');
 }
 function leave(allowRefresh=false,discard=false){
  const draft=currentDraft();
  const allowed=(!busyRef.current||allowRefresh&&refreshing.current)&&!['saving','uncertain'].includes(session.current?.getSnapshot().phase??'')&&
   (!draft||JSON.stringify(draft.fields)===draft.initial||
    !discard&&(!!(draft.localDraftRevision&&!draft.localDraftRetentionFailed)||!!(draft.localDraftId&&retainLocalDraft(draft)))||
    window.confirm('放弃尚未保存的修改？'));
  if(allowed&&type==='journal')resetJournalAutosave();
  return allowed;
 }
 useEffect(()=>{if(navigationGuard)navigationGuard.current=()=>leave(allowNavigationDuringRefresh);return()=>{if(navigationGuard)navigationGuard.current=null;};});
 const unretainedChanges=dirty&&(!activeDraft?.localDraftRevision||activeDraft.localDraftRetentionFailed);
 useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{if(unretainedChanges||blocked){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[unretainedChanges,blocked]);
 async function refresh(){
  if(!assistantIsActive())return;
  const token=++generation.current;
  refreshRequest.current?.abort();
  const controller=new AbortController();
  refreshRequest.current=controller;
  const isCurrent=()=>token===generation.current&&!controller.signal.aborted&&assistantIsActive();
  async function read(path:string){
   if(isCurrent()){
    const result=await json(path,controller.signal);
    if(isCurrent())return result;
   }
   throw new DOMException('Background read cancelled','AbortError');
  }
  refreshing.current=true;setBusy(true);setError('');
  try{
   const next=readStatus(await read('status'));
   if(!recordModuleEnabled(type,next))throw Error('此模块尚未开放。');
   if(thoughtPopup&&keyOf(next)!==thoughtPopup.scope)throw Error('本人空间已变化，请重新核对。');
   if(thoughtPopup&&!canWriteThought(next))throw Error('当前没有新增思考权限。');
   const data=thoughtPopup?{items:[],truncated:false,total:0}:await read(type+'/snapshot');
   if(!Array.isArray(data.items)||data.truncated!==false||data.total!==data.items.length)throw Error('完整记录未读取完成。');
   const rows=data.items.map((entry:unknown)=>ownerRecord(entry,type,next.spaceId));
   const references=thoughtPopup?{items:await readThoughtTopicSnapshot(next.spaceId,read)}:
    await read('overview?today='+new Date().toISOString().slice(0,10));
   let after=readStatus(await read('status'));
   if(!recordModuleEnabled(type,after))throw Error('此模块尚未开放。');
   if(!isCurrent())return;
   const scope=keyOf(after);
   if(keyOf(next)!==scope){
    if(type==='journal'||type==='health'){
     discardJournalDraft();hide();setError('本人空间已变化，请重新核对。');
    }
    return;
   }
   if(thoughtPopup&&!canWriteThought(after))throw Error('当前没有新增思考权限。');
   if(type==='journal'&&draftCache.current?.scope!==scope)draftCache.current=null;
   let recoveredTopics:PublicEntry[]|undefined;
   if(!thoughtPopup&&draftCache.current?.editor.thoughtNeedsAuthorization){
    if(!canWriteThought(after))throw Error('本人身份或写入权限须重新核对。');
    recoveredTopics=await readThoughtTopicSnapshot(after.spaceId,read);
    after=readStatus(await read('status'));
    if(!isCurrent())return;
    if(keyOf(after)!==scope){discardJournalDraft();throw Error('本人空间已变化，请重新核对。');}
    if(!canWriteThought(after))throw Error('本人身份或写入权限须重新核对。');
   }
   if(current.current&&keyOf(current.current)!==scope){
    if(type==='health')bodyScroll.current={};
    if(type==='journal')resetJournalAutosave();
    setEditor(null);setHistory([]);setResumeId('');session.current?.invalidateBinding();session.current=null;
   }
   current.current=after;setStatus(after);setEntries(rows);
   if(manualJournalDrafts&&!thoughtPopup&&after.writable)updateLocalDrafts(after);
   else setLocalDrafts([]);
   if(type==='person')setRelatedJournals(projectRelatedJournals(references,projectPeopleEntries(rows,after.spaceId),after.spaceId));
   const refs=emptyOptions();
   for(const entry of references.items??[]){
    const kind=entry.draft?.personal?.type;
    if(kind in refs)refs[kind].push(entry);
   }
   if(recoveredTopics)refs.topic=recoveredTopics;
   if(type==='career'||type==='portfolio')refs[type]=rows;
   setOptions(refs);
   if(draftCache.current?.bodySection && (draftCache.current.scope!==scope||
    healthHistoryRecord(scope)?.id!==draftCache.current.editor.entry?.id))draftCache.current=null;
   if(!session.current&&draftCache.current?.scope===scope&&!draftCache.current.bodySection){
    const cached=draftCache.current;
    setEditor(cached.editor.thoughtNeedsAuthorization?{...cached.editor,thoughtNeedsAuthorization:false}:cached.editor);
    setHistory(cached.history);draftCache.current=null;
   }
   if(!session.current){
    const binding={ownerId:after.ownerId,spaceId:after.spaceId};
    const nextSession:PersonalMutationSession=new PersonalMutationSession({
     binding,storage:localStorage,verifyReadback:true,
     fetcher:type==='health'?async(input,init)=>{
      const response=await fetch(input,init);
      if(session.current!==nextSession)return response;
      const statusRead=input==='/api/platform/personal/status'&&response.status===200;
      const details=statusRead||response.status===400?await response.clone().json().catch(()=>null):null;
      const healthClosed=statusRead&&details?.scope==='personal-manual-candidate'&&
       keyOf(details)===scope&&details.storageVerified===true&&details.healthEnabled===false;
      // Invalidate only the session that received the denial, retaining its original command.
      if(session.current===nextSession&&(healthAccessDenied(response.status,details?.error?.code)||healthClosed))concealHealthAfterDenial();
      return response;
     }:undefined,
     onAuthorizationLost:type==='journal'?recheckJournalAuthorization:undefined,
     onVerifiedReadback:command=>{
      if(command.type!=='journal'||command.id!==null||!isJournalDraftCommandKey(command.key))return;
      forgetConfirmedJournalDraft(window.sessionStorage,command,command.key);
      if(manualJournalDrafts&&!thoughtPopup)updateLocalDrafts(command);
     },
     assertBinding:()=>!!current.current&&keyOf(current.current)===scope&&assistantIsActive(),
    });
    session.current=nextSession;
    nextSession.subscribe(()=>{if(session.current===nextSession)setMutation(nextSession.getSnapshot());});
    setMutation(nextSession.getSnapshot());
   }
  }catch(e){
   if(!isCurrent())return;
   const retained=draftCache.current;
   hide();
   if(type!=='journal')draftCache.current=retained;
   if(type==='health'&&(retained?.bodySection||health.section==='body'))draftCache.current=null;
   setError(e instanceof Error?e.message:'读取未完成。');
  }finally{
   if(refreshRequest.current===controller)refreshRequest.current=null;
   if(isCurrent()){refreshing.current=false;setBusy(false);}
  }
 }
 function recheckJournalAuthorization(){
  hide();
  setError('本人身份或写入权限须重新核对。');
  window.dispatchEvent(new Event('focus'));
 }
 function concealHealthAfterDenial(){
  editorRef.current=null;
  draftCache.current=null;
  healthDetail.current=null;
  healthTrigger.current=null;
  editorTrigger.current=null;
  healthClosePending.current=false;
  bodyScroll.current={};
  setBodyFocus(null);
  setHealthHistoryUnavailable(false);
  hide();
  setNotice('');
  setError('健康记录访问权限须重新核对。请刷新后重新打开。');
 }
 function discardJournalDraft(){
  if(type==='journal')resetJournalAutosave();
  draftCache.current=null;editorRef.current=null;setEditor(null);
 }
 async function recheckThoughtTopics(){
  const bound=current.current;
  if(!bound||!editorRef.current?.thought||busyRef.current||blocked||verified===false||!assistantIsActive())return;
  const scope=keyOf(bound),token=++generation.current;
  busyRef.current=true;setBusy(true);setError('');
  async function confirmAuthority(){
   if(!assistantIsActive())return false;
   const access=readStatus(await json('status'));
   if(token!==generation.current||!assistantIsActive())return false;
   if(keyOf(access)!==scope){
    discardJournalDraft();hide();setError('本人空间已变化，请重新核对。');
    return false;
   }
   current.current=access;setStatus(access);
   if(!canWriteThought(access)){
    if(thoughtPopup)hide();
    setError('当前没有新增思考权限。');
   }
   return canWriteThought(access);
  }
  try{
   if(!await confirmAuthority())return;
   const checked=await readThoughtTopicSnapshot(bound.spaceId);
   if(token!==generation.current||!await confirmAuthority())return;
   setOptions(previous=>({...previous,topic:checked}));
   setEditor(draft=>draft?.thought?{...draft,thoughtNeedsReview:false,
    localDraftRetentionFailed:!!draft.localDraftId,
    fields:{...draft.fields,personal:{type:'journal',links:emptyLinks()}}}:draft);
   if(session.current?.getSnapshot().phase==='rejected')session.current.cancel();
  }catch(error){
   if(token!==generation.current)return;
   if(error instanceof PersonalReadError&&(error.status===401||error.status===403)){
    const draft=editorRef.current;
    if(draft?.thought)editorRef.current={...draft,thoughtNeedsReview:true,thoughtNeedsAuthorization:true};
    recheckJournalAuthorization();
    if(hasPrivacyBoundary)window.dispatchEvent(new Event('pageshow'));
    return;
   }
   setEditor(draft=>draft?.thought?{...draft,thoughtNeedsReview:true}:draft);
   setError('暂时无法核对标签，请重试。');
  }finally{
   if(token===generation.current){busyRef.current=false;setBusy(false);}
  }
 }
 function hide(){
  if(type==='journal')resetJournalAutosave();
  const bodySection=healthDetail.current?.bodySection;
  if(current.current&&editorRef.current&&(!bodySection||JSON.stringify(editorRef.current.fields)!==editorRef.current.initial)){
   draftCache.current={scope:keyOf(current.current),editor:editorRef.current,history:[],bodySection:bodySection??undefined};
  }
  if(bodySection){
   healthDetail.current=null;healthTrigger.current=null;editorRef.current=null;
  }
  setLocalDrafts([]);setLocalDraftError('');
  generation.current++;
  refreshRequest.current?.abort();refreshRequest.current=null;
  refreshing.current=false;current.current=null;setStatus(null);setEntries([]);setRelatedJournals(null);setResumeId('');setEditor(null);setHistory([]);setOptions(emptyOptions());session.current?.invalidateBinding();session.current=null;setMutation(null);setBusy(false);
 }
 useEffect(()=>{
  setView(initialRecordView(type,careerSection));
  setLinkedProfile(linkedPersonId);
  const visibility=()=>{if(document.visibilityState==='hidden')hide();else if(!hasPrivacyBoundary)void refresh();};
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pagehide',hide);
  return()=>{hide();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pagehide',hide);};
 },[type,hasPrivacyBoundary,linkedPersonId,careerSection]);
 useEffect(()=>{if(verified===false)hide();else void refresh();},[type,verified,linkedPersonId]);
 function closeHealthHistory(){
  const detail=healthDetail.current;
  if(!detail||healthHistoryRecord(detail.scope)?.id!==detail.id)return false;
  if(closeHealthHistoryRecord(detail.id,detail.scope,detail.bodySection))return true;
  healthDetail.current=null;
  return false;
 }
 function closeEditor(){
  if(type==='health'&&healthDetail.current&&healthHistoryRecord(healthDetail.current.scope)?.id===healthDetail.current.id){
   // Wait for a pushed list entry to be restored before unmounting the dialog.
   if(blocked||healthClosePending.current)return;
   if(healthDetail.current.bodySection&&!leave())return;
   healthClosePending.current=closeHealthHistory();
   if(healthClosePending.current){
    if(healthDetail.current?.bodySection)editorRef.current=null;
    return;
   }
  }else if(!leave(false,!!thoughtPopup))return;
  if(type==='health')editorRef.current=null;
  if(thoughtPopup){
   const draft=currentDraft(),binding=current.current;
   if(draft?.localDraftId&&draft.localDraftRevision&&binding&&keyOf(binding)===thoughtPopup.scope&&
     JSON.stringify(draft.fields)!==draft.initial){
    try{forgetJournalDraft(window.sessionStorage,binding,{id:draft.localDraftId,revision:draft.localDraftRevision});}
    catch{setLocalDraftError('暂时无法丢弃草稿。请保留本页再试。');return;}
   }
   discardJournalDraft();thoughtPopup.onDismiss();return;
  }
  if(editorRef.current?.localDraftId&&current.current)updateLocalDrafts(current.current);
  setEditor(null);
 }
 async function open(entry:PublicEntry,healthMode?:'push'|'restore',bodySection:BodySection|null=null,calendarTrigger?:HTMLButtonElement){
  if(!leave()||!current.current)return;
  const bound=current.current,binding=keyOf(bound),token=generation.current,url=window.location.href;
  if(healthMode)busyRef.current=true;
  setBusy(true);setError('');
  try{
   const data=await json(type+'/'+entry.id),row=ownerRecord(data.entry,type,bound.spaceId);
   const versions=await json(type+'/'+entry.id+'/history'),after=readStatus(await json('status'));
   if(token!==generation.current||!current.current||binding!==keyOf(current.current))return;
   if(binding!==keyOf(after)){
    if(type==='health'){
     hide();draftCache.current=null;setError('本人空间已变化，请重新核对。');
    }
    return;
   }
   if(type==='health'&&!recordModuleEnabled(type,after)){
    hide();
    draftCache.current=null;
    healthDetail.current=null;
    healthTrigger.current=null;
    editorTrigger.current=null;
    setError('此模块尚未开放。');
    return;
   }
   const checkedHistory=(versions.items??[]).map((item:unknown)=>ownerRecord(item,type,after.spaceId));
   if(bodySection&&(!Array.isArray(versions.items)||checkedHistory.some((version:PublicEntry)=>
    version.id!==row.id||version.source.id!==row.source.id)))throw Error('记录历史无法核对。');
   if(healthMode){
    if(url!==window.location.href||(healthMode==='restore'&&healthHistoryRecord(binding)?.id!==entry.id))return;
    if(bodySection&&(row.id!==entry.id||row.source.id!==entry.source.id||row.revision<entry.revision||
     bodySectionSummary((recordFields(row,'health') as HealthPersonalFields).personal,bodySection)===null)){
     if(healthMode==='restore')setHealthHistoryUnavailable(true);
     else setError('这条身体测量记录已变化，请刷新列表。');
     return;
    }
    const detailUrl=bodySection?new URL(bodySectionHref(bodySection,entry.id),url).href:url;
    if(healthMode==='push')pushHealthHistoryRecord(entry.id,binding,detailUrl);
    healthTrigger.current=entry.id;
    healthDetail.current={id:entry.id,scope:binding,url:detailUrl,bodySection};
   }
   if(type==='health')editorTrigger.current=calendarTrigger??null;
   const fields=recordFields(row,type);
   if(type==='journal'&&session.current?.getSnapshot().phase==='rejected')session.current.cancel();
   const retained=bodySection?draftCache.current:null;
   const cached=retained?.editor.entry;
   if(retained?.bodySection)draftCache.current=null;
   setEditor(after.writable&&retained?.scope===binding&&retained.bodySection===bodySection&&cached&&
    cached.id===row.id&&cached.source.id===row.source.id&&cached.revision===row.revision
    ?retained.editor:{entry:row,fields,initial:JSON.stringify(fields)});
   setHistory(checkedHistory);
   if(type==='health'&&after.writable!==current.current.writable){current.current=after;setStatus(after);}
  }catch(e){
   if(token!==generation.current)return;
   if(type==='health'&&e instanceof PersonalReadError&&healthAccessDenied(e.status,e.code)){
    concealHealthAfterDenial();
    return;
   }
   setError(e instanceof Error?e.message:'读取未完成。');
  }
  finally{
   if(token===generation.current){
    if(healthMode)busyRef.current=false;
    setBusy(false);
   }
  }
 }
 const onHealthPop=useRef<()=>void>(()=>{});
 onHealthPop.current=()=>{
  healthClosePending.current=false;
  if(!current.current)return;
  const scope=keyOf(current.current),location=healthHistoryRecord(scope),detail=healthDetail.current;
  const sameDetail=!!detail&&detail.id===location?.id&&detail.scope===scope&&detail.bodySection===location.bodySection;
  if(detail&&!sameDetail){
   if(detail.scope===scope&&!leave()){
    pushHealthHistoryRecord(detail.id,detail.scope,detail.url);
    return;
   }
   healthDetail.current=null;
   editorRef.current=null;
   setEditor(null);
  }
  const restoring=location&&!sameDetail;
  const entry=restoring?entries.find(entry=>{
   if(entry.id!==location.id)return false;
   const fields=recordFields(entry,'health') as HealthPersonalFields;
   return location.bodySection?bodySectionSummary(fields.personal,location.bodySection)!==null:fields.personal.healthKind==='training';
  }):undefined;
  setHealthHistoryUnavailable(!!restoring&&!entry);
  if(entry&&location)void open(entry,'restore',location.bodySection);
 };
 useEffect(()=>{
  if(type!=='health')return;
  const sync=()=>onHealthPop.current();
  window.addEventListener('popstate',sync);
  return()=>window.removeEventListener('popstate',sync);
 },[type]);
 useEffect(()=>{
  // A document reload restores the browser entry before the private snapshot is ready.
  if(type==='health'&&status&&current.current===status)onHealthPop.current();
 },[type,status,entries]);
 async function save(mode:'manual'|'autosave'='manual'){
  cancelAutosaveTimer();
  const active=session.current,token=generation.current;
  if(!editor||status?.writable!==true||!active||blocked||verified===false||novelTopicRequired||
   (editor.thought&&!thoughtSaveReady))return;
  const autosave=mode==='autosave';
  if(autosave&&(!editor.entry||verifiedRef.current!==true||!current.current?.writable||
   editorRef.current!==editor||document.visibilityState!=='visible'||busyRef.current||
   ['saving','uncertain','rejected'].includes(active.getSnapshot().phase)))return;
  const body=journalBody.current;
  const selection=autosave&&editor.entry&&body&&document.activeElement===body
   ?{field:body,entryId:editor.entry.id,start:body.selectionStart,end:body.selectionEnd,direction:body.selectionDirection}
   :null;
  setError('');setNotice('');setJournalSaveNotice('');
  try{
   const fields=normalizePersonalFields(type,thoughtTitlePreview?{...editor.fields,title:thoughtTitlePreview}:editor.fields);
   const routine=type==='journal'?readJournalRoutine(editor.fields.text):null;
   if(routine&&!Object.values(routine).some(Boolean))throw Error('请至少填写一段日记内容。');
   const binding={ownerId:status.ownerId,spaceId:status.spaceId};
   const nonce=crypto.randomUUID();
   const retained=editor.localDraftId?retainLocalDraft(editor):undefined;
   if(editor.localDraftRevision&&!retained)return;
   const key=retained?journalDraftCommandKey(retained,nonce,!!thoughtPopup):(thoughtPopup?'thought-':'record-')+(assistant?.key??nonce);
   const command=makePersonalCommand(binding,type,editor.entry?.id??null,fields,key,true,editor.entry?.revision);
   await active.submit(command,type==='journal');
   if(active!==session.current||(!autosave&&token!==generation.current))return;
   const result=active.getSnapshot();
   if(result.phase!=='saved'||!result.saved){
    if(autosave)resetJournalAutosave();
    if(editor.thought&&result.phase==='rejected')setEditor(draft=>draft?.thought?{...draft,thoughtNeedsReview:true}:draft);
    return;
   }
   const newer=result.observed&&result.observed.revision>result.saved.revision;
   if(autosave){
    const saved=result.saved,observed=result.observed??saved;
    if(newer)resetJournalAutosave();
    else journalSelection.current=selection;
    setJournalSaveNotice(newer?'本次自动保存已确认。另有较新版本，请重新打开核对。':'正文已自动保存');
    const savedFields=recordFields(saved,'journal');
    setEditor(latest=>latest?.entry?.id===saved.id?{
     entry:saved,fields:latest.fields===editor.fields?savedFields:latest.fields,initial:JSON.stringify(savedFields),
    }:latest);
    // Keep the same 50-entry window as the history endpoint.
    setHistory(versions=>[saved,...versions.filter(version=>version.revision!==saved.revision)].slice(0,50));
    setEntries(rows=>rows.map(row=>row.id===observed.id?observed:row));
    onJournalSaved?.();
    return;
   }
   discardJournalDraft();
   if(type==='health'){closeHealthHistory();healthDetail.current=null;}
   setNotice(newer?'本次保存已确认；记录随后有更新，列表显示最新版本。':'已保存');
   if(type==='journal')onJournalSaved?.();
   if(!thoughtPopup)await refresh();
  }catch(e){
   if(autosave)resetJournalAutosave();
   setError(e instanceof Error?e.message:'请核对输入。');
  }
 }
 useEffect(()=>{
  if(!writeJournal||type!=='journal'||!journalAutosave||journalComposing||!editor?.entry||
   verified!==true||!status?.writable||blocked||journalRevisionChanged||mutation?.phase==='rejected')return;
  const saved=recordFields(editor.entry,'journal'),body=editor.fields.text;
  if(!body.trim()||body===saved.text||JSON.stringify({...editor.fields,text:saved.text})!==editor.initial)return;
  const routine=readJournalRoutine(editor.fields.text);
  if(routine&&!Object.values(routine).some(Boolean))return;
  const token=generation.current;
  autosaveTimer.current=window.setTimeout(()=>{
   autosaveTimer.current=undefined;
   if(token===generation.current)void save('autosave');
  },journalAutosaveDelayMs);
  return cancelAutosaveTimer;
 },[writeJournal,type,journalAutosave,journalComposing,editor,verified,status,blocked,journalRevisionChanged,mutation?.phase]);
 function create(kind?:PortfolioKind,trigger?:HTMLButtonElement){
  if(blocked||awaitingJournalDay||!status?.writable||!leave())return;
  const fields=type==='health'?emptyHealthFields(health.kind,zone()):careerSection==='resume'?emptyRecordFields('career',zone(),'resume'):fresh(type,kind);
  if(type==='journal'&&writeJournal&&journalDay)fields.occurredOn=journalDay;
  if(type==='media'){
   if(mediaKind!=='all'){
    const personal=emptyMediaPersonal(mediaKind==='screen'?'film':mediaKind==='reading'||mediaKind==='novel'?'book':mediaKind);
    if(mediaKind==='novel'){
     const topics=options.topic.filter(isNovelTopic);
     if(topics.length===1)personal.links.topics=[{id:topics[0].id,sourceId:topics[0].source.id,revision:topics[0].revision}];
    }
    fields.personal=personal;
   }
  }
  if(type==='person'||type==='media')editorTrigger.current=trigger??null;
  setEditor({entry:null,fields,initial:JSON.stringify(fields),fromNovelShelf:type==='media'&&mediaKind==='novel',
   ...(manualJournalDrafts?{localDraftId:crypto.randomUUID()}:{})});
  setHistory([]);
  setNotice('');
 }
 async function move(id:string,state:string){
  const active=session.current,bound=current.current,token=generation.current;
  if(!active||!bound||!bound.writable||busyRef.current||editorRef.current||['saving','uncertain'].includes(active.getSnapshot().phase))return;
  busyRef.current=true;setBusy(true);setError('');setNotice('');
  try{const data=await json(type+'/'+id);if(token!==generation.current||active!==session.current||!current.current||keyOf(bound)!==keyOf(current.current))return;
   const entry=ownerRecord(data.entry,type,bound.spaceId),fields=recordStageFields(type,recordFields(entry,type),state);
   await active.submit(makePersonalCommand({ownerId:bound.ownerId,spaceId:bound.spaceId},type,entry.id,fields,'record-'+crypto.randomUUID(),true,entry.revision));
   if(token!==generation.current||active!==session.current)return;
   if(active.getSnapshot().phase==='saved'){setNotice('已更新状态');await refresh();}
  }catch(e){if(token===generation.current)setError(e instanceof Error?e.message:'状态尚未更新，请重试。');}
  finally{if(token===generation.current){busyRef.current=false;setBusy(false);}}
 }
 async function retry(){
  const active=session.current,pending=mutation?.pending,token=generation.current;
  if(!active||!pending||!mayRetry(pending))return;
  await active.retry(pending.type==='journal');
  if(active!==session.current||token!==generation.current||active.getSnapshot().phase!=='saved')return;
  discardJournalDraft();setHistory([]);setNotice('上次的'+recordLabels[pending.type]+'已保存');
  if(pending.type==='journal')onJournalSaved?.();
  if(!thoughtPopup)await refresh();
 }
 function popupOwnsRequest(pending:NonNullable<PersonalState['pending']>){
  return pending.type==='journal'&&pending.id===null&&(assistant?pending.key==='thought-'+assistant.key:pending.key.startsWith('thought-'));
 }
 function mayRetry(pending:NonNullable<PersonalState['pending']>){
  if(thoughtPopup&&(!popupOwnsRequest(pending)||!thoughtAllowed))return false;
  return status?.writable===true&&verified!==false&&!busy&&(pending.type!=='journal'||status.allowedTypes.includes('journal'));
 }
 const sectionEntries=useMemo(()=>careerSection?entries.filter(entry=>{
  const record=recordFields(entry,'career').personal;
  return record?.type==='career'&&(record.careerKind==='resume')===(careerSection==='resume');
 }):entries,[entries,careerSection]);
 const rows=useMemo(()=>sectionEntries.filter(entry=>JSON.stringify(entry.draft).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),[sectionEntries,search]);
 const healthEntries=useMemo(()=>type==='health'?rows.flatMap(entry=>{
  const fields=recordFields(entry,'health') as HealthPersonalFields;
  return fields.personal.healthKind===health.kind?[{id:entry.id,revision:entry.revision,fields}]:[];
 }):[],[rows,type,health.kind]);
 const tableRows=useMemo(()=>{
  if(type==='health'){
   const visibleHealthIds=new Set(healthEntries.filter(({fields})=>health.bodySection
    ?bodySectionSummary(fields.personal,health.bodySection)!==null
    :health.section!=='exercise'||matchesExerciseRecord(fields,health.category,health.status)).map(({id})=>id));
   return rows.filter(entry=>visibleHealthIds.has(entry.id));
  }
  if(type!=='media'||mediaKind==='all')return rows;
  return rows.filter(entry=>{
   const personal=recordFields(entry,'media').personal;
   return personal?.type==='media'&&matchesMediaBrowse(personal,mediaKind,options.topic);
  });
 },[type,rows,healthEntries,health.section,health.bodySection,health.category,health.status,mediaKind,options.topic]);
 const focusRowIndex=bodyFocus&&bodyFocus.section===bodySection
  ?tableRows.findIndex(entry=>entry.id===bodyFocus.id):-1;
 useEffect(()=>{
  if(!bodyFocus)return;
  let frame=0,attempts=0;
  const selector='[data-health-record="'+CSS.escape(bodyFocus.id)+'"]';
  const focus=()=>{
   if(editorRef.current){setBodyFocus(null);return;}
   if(focusRowIndex>=0&&!bodyGrid.current?.querySelector(selector)&&++attempts<8){
    frame=requestAnimationFrame(focus);
    return;
   }
   // Clearing the scroll request rerenders the virtual grid and can replace the focused cell.
   flushSync(()=>setBodyFocus(null));
   const target=focusRowIndex>=0?bodyGrid.current?.querySelector<HTMLElement>(selector):null;
   (target??root.current?.querySelector<HTMLAnchorElement>('[aria-label="身体指标记录"] a[aria-current]'))?.focus({preventScroll:true});
  };
  frame=requestAnimationFrame(focus);
  return()=>cancelAnimationFrame(frame);
 },[bodyFocus,focusRowIndex]);
 const healthFiltered=!!search.trim()||health.category!=='all'||health.status!=='all';
 const emptyTable=type==='person'?(entries.length?'没有符合搜索条件的人物。':'暂无已确认人物。'):type==='health'
  ? (healthFiltered?'当前筛选下暂无已读记录。':'当前分区暂无已读记录。')
  : type==='media'&&(mediaKind!=='all'||search.trim())?'没有匹配的作品，试试其他类型或关键词。':'还没有'+title+'记录，点击“新增'+title+'”开始记录。';
 const personSpace=type==='person'&&status?status.spaceId:null;
 const allPeople=useMemo(()=>personSpace===null?[]:projectPeopleEntries(entries,personSpace),[entries,personSpace]);
 const people=useMemo(()=>{
  if(!allPeople.length)return allPeople;
  const visibleIds=new Set(rows.map(row=>row.id));
  return allPeople.filter(person=>visibleIds.has(person.id)&&(!linkedProfile||person.id===linkedProfile));
 },[allPeople,rows,linkedProfile]);
 const mediaEntries=useMemo(()=>type==='media'?tableRows.map(entry=>({id:entry.id,revision:entry.revision,fields:recordFields(entry,type) as MediaPersonalFields})):[],[tableRows,type]);
 const mediaBoardKind=mediaKind==='reading'||mediaKind==='novel'?'book':mediaKind;
 const careerEntries=useMemo(()=>type==='career'?entries.map(entry=>({id:entry.id,sourceId:entry.source.id,revision:entry.revision,fields:recordFields(entry,type) as CareerPersonalFields})):[],[entries,type]);
 const resumes=careerEntries.filter(row=>row.fields.personal.careerKind==='resume'&&rows.some(entry=>entry.id===row.id)),selectedResume=resumes.find(row=>row.id===resumeId)??resumes[0]??null;
 const portfolioEntries=useMemo(()=>type==='portfolio'?rows.map(entry=>({id:entry.id,sourceId:entry.source.id,revision:entry.revision,fields:recordFields(entry,type) as PortfolioPersonalFields})):[],[rows,type]);
 const openById=(id:string,trigger?:HTMLButtonElement)=>{
  const entry=entries.find(entry=>entry.id===id);
  if(!entry)return;
  if(type==='media')editorTrigger.current=trigger??null;
  void open(entry,undefined,null,type==='health'?trigger:undefined);
 };
 const recordSummary=(value:RecordFields)=>type==='person'?personSummary(value.personal as PersonPersonal).join(' · ')||'—':type==='health'?(health.bodySection?bodySectionSummary((value as HealthPersonalFields).personal,health.bodySection)??'':healthSummary(value as HealthPersonalFields)):type==='media'?mediaSummary(value.personal as MediaPersonal).join(' · '):type==='career'?careerSummary(value.personal as CareerPersonal).join(' · '):type==='portfolio'?portfolioSummary(value.personal as PersonalPortfolio).join(' · '):value.text.replace(/\s+/g,' ').slice(0,110);
 const columns:ColumnDef<typeof dataGridFeatures,PublicEntry>[]=[{id:'title',header:type==='person'?'姓名':compactHealth?'记录':'标题',size:280,minSize:180,meta:{fillWidth:true},cell:({row})=>{
  const entry=row.original,fields=recordFields(entry,type);
  const detailId=type==='health'&&(health.section==='exercise'||health.bodySection)?entry.id:undefined;
  const href=health.bodySection?bodySectionHref(health.bodySection,entry.id):undefined;
  const openRow=()=>void open(entry,detailId?'push':undefined,health.bodySection);
  if(compactHealth)return <CompactHealthRow title={fields.title} summary={recordSummary(fields)} date={fields.occurredOn}
   detailId={detailId} href={href} onOpen={openRow}/>;
  if(href)return <Button asChild variant="ghost" className={s.titleButton}>
   <a href={href} data-health-record={detailId} onClick={event=>followHealthLink(event,openRow)}>{fields.title}</a>
  </Button>;
  return <Button variant="ghost" className={s.titleButton} data-health-record={detailId}
   data-media-record={type==='media'?entry.id:undefined}
   onClick={type==='media'?event=>openById(entry.id,event.currentTarget):openRow}>{fields.title}</Button>;
 }},{id:'summary',header:type==='person'?'关系与生日':type==='health'?'记录摘要':'正文摘要',size:360,cell:({row})=>{const value=recordFields(row.original,type);return <span className={s.summary}>{recordSummary(value)}</span>;}},{id:'date',header:'记录日期',size:130,cell:({row})=>recordFields(row.original,type).occurredOn??'—'}];
 const table=useTable({features:dataGridFeatures,data:tableRows,columns,getRowId:entry=>entry.id,enableRowSelection:false,state:{pagination:{pageIndex:0,pageSize:Math.max(tableRows.length,1)},columnVisibility:{summary:!compactHealth,date:!compactHealth}},autoResetPageIndex:false});
 const careerRecord=type==='career'&&editor?.entry?{id:editor.entry.id,sourceId:editor.entry.source.id,revision:editor.entry.revision,fields:recordFields(editor.entry,'career') as CareerPersonalFields}:null;
 const fields=editor?.fields,links=fields?.personal?.type==='journal'?fields.personal.links:emptyLinks();
 const media=fields?.personal;
 const savedMediaDraft=type==='media'?editor?.entry?.draft:null;
 const lockMediaKind=!!savedMediaDraft&&'personal' in savedMediaDraft&&isExtendedMediaPersonal(savedMediaDraft.personal);
 const novelTopicRequired=editor?.fromNovelShelf===true&&
  (media?.type!=='media'||!matchesMediaBrowse(media,'novel',options.topic));
 const setFields=(fields:RecordFields)=>{
  if(type==='journal'){cancelAutosaveTimer();setJournalSaveNotice('');}
  const draft=editorRef.current;
  if(draft?.localDraftId){
   const edited={...draft,fields};
   const saved=retainLocalDraft(edited);
   const next={...edited,localDraftRevision:saved?.revision??draft.localDraftRevision,localDraftRetentionFailed:!saved};
   editorRef.current=next;
   setEditor(next);
   return;
  }
  setEditor(old=>old?{...old,fields}:old);
 };
 function peoplePins(values:PersonalReference[]){return <label>关联人物<select multiple value={values.map(value=>JSON.stringify(value))} onChange={event=>setFields({...fields!,personal:{type:'journal',links:{...links,people:[...event.target.selectedOptions].map(option=>JSON.parse(option.value))}}})}>{values.filter(value=>!options.person.some(entry=>entry.id===value.id&&entry.source.id===value.sourceId&&entry.revision===value.revision)).map(value=><option key={value.id} value={JSON.stringify(value)}>保留原人物引用（版本 {value.revision}）</option>)}{options.person.map(entry=><option key={entry.id} value={JSON.stringify({id:entry.id,sourceId:entry.source.id,revision:entry.revision})}>{recordFields(entry,'person').title}</option>)}</select></label>;}
 const recordCount=type==='health'
  ? (health.view==='table'?tableRows.length:healthEntries.length)
  : (type==='media'?tableRows.length:sectionEntries.length);
 const gridRowEstimate=compactHealth?104:44;
 const healthGridStyle=type==='health'?{minHeight:0,height:`min(65vh,780px,${Math.max(136,52+tableRows.length*gridRowEstimate)}px)`}:undefined;
 const toolbar=<div className={s.toolbar}>{(!bodyLanding||!status)&&<><Input aria-label={'搜索'+title} placeholder={'搜索'+title} value={search} onChange={e=>{setLinkedProfile(undefined);setSearch(e.target.value);}}/><span className={s.count}>{status?recordCount+' 条':'正在读取'}</span></>}
   {type==='media'&&<label className={s.metric}>筛选作品<select value={mediaKind} disabled={!status} onChange={event=>setMediaKind(event.target.value as MediaBrowseFilter)}>
    <option value="all">全部作品</option>
    {mediaBrowseGroups.map(group=><optgroup key={group.label} label={group.label}>
     {group.options.map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}
    </optgroup>)}
   </select></label>}
   {type==='person'&&<div className={s.views} aria-label="人物视图"><Button variant={view==='table'?'secondary':'ghost'} aria-pressed={view==='table'} disabled={!status} onClick={()=>{setLinkedProfile(undefined);setView('table');}}>人物列表</Button><Button variant={view==='overview'?'secondary':'ghost'} aria-pressed={view==='overview'} disabled={!status} onClick={()=>setView('overview')}>人物概览</Button></div>}
   {type==='health'&&status&&!bodyLanding&&<HealthViewControls section={health.section} view={health.view} onView={health.setView}/>}
   {['media','career','portfolio'].includes(type)&&<div className={s.views} role="group" aria-label="视图">
    {type==='media'&&<Button variant={view==='gallery'?'secondary':'ghost'} aria-pressed={view==='gallery'} onClick={()=>setView('gallery')}>画廊</Button>}
    <Button variant={view==='table'?'secondary':'ghost'} aria-pressed={view==='table'} onClick={()=>setView('table')}>表格</Button>
    {type!=='portfolio'&&careerSection!=='resume'&&<Button variant={view==='board'?'secondary':'ghost'} aria-pressed={view==='board'} onClick={()=>setView('board')}>{type==='career'?'求职看板':'看板'}</Button>}
    {type==='career'&&careerSection!=='career'&&<Button variant={view==='resume'?'secondary':'ghost'} aria-pressed={view==='resume'} onClick={()=>setView('resume')}>简历</Button>}
    {type==='portfolio'&&<Button variant={view==='overview'?'secondary':'ghost'} aria-pressed={view==='overview'} onClick={()=>setView('overview')}>概览</Button>}
   </div>}
   <Button variant="outline" disabled={blocked||dirty} onClick={()=>void refresh()}>刷新</Button>
   {type==='person'
    ?status?.writable===true&&verified!==false&&<Button type="button" disabled={blocked} onClick={event=>create(undefined,event.currentTarget)}>新增人物</Button>
    :<Button disabled={!status?.writable||blocked||awaitingJournalDay} onClick={event=>create(undefined,event.currentTarget)}>新增{type==='health'?healthKindLabels[health.kind]:title}</Button>}</div>;
 const recovery=mutation?.phase==='uncertain'&&<div className={s.recovery}>
  {mutation.pending?
   thoughtPopup&&!popupOwnsRequest(mutation.pending)?<p>另有待确认的保存，请回原入口核对。</p>:
   <Button type="button" variant="outline" disabled={!mayRetry(mutation.pending)}
   onClick={()=>void retry()}>继续上次保存（{recordLabels[mutation.pending.type]}）</Button>:<p>保留的请求无法核对，请保留当前页面。</p>}
 </div>;
 const feedback=<>
  {type==='health'&&status&&healthHistoryUnavailable&&healthHistoryRecord(keyOf(status))&&<p role="status">{health.section==='exercise'?'这条运动记录不在当前已读列表。':'这条身体测量记录不在当前分区的已读列表。'}</p>}
  {error&&!(type==='journal'&&editor)&&<p role="alert" className={s.error}>{error}</p>}{notice&&<p role="status" data-record-notice>{notice}</p>}
  {!(type==='journal'&&editor)&&<>{mutation?.error&&<p role="alert">{mutation.error}</p>}{recovery}</>}
 </>;
 const trendSelection=health.bodySection==='circumference'&&health.view==='trend'
  ? selectCircumferenceTrend(healthEntries,health.metric)
  : {metrics:health.metrics,metric:health.metric??health.metrics[0]};
 const records=<>
  {status&&type==='media'&&mediaKind==='novel'&&<p className={s.description}>此处显示已关联「网文」或「小说」主题的书籍。</p>}
  {status&&type==='health'&&health.view!=='training'&&<HealthSourceNote showNutrition={health.section==='body'}/>}
  {bodyLanding?(status&&<BodyOriginalsLink onOpen={health.showBodyOriginals}/>):status&&view==='overview'&&type==='person'?<div className={s.contentView}><PeopleOverview people={people} allPeople={allPeople} onOpen={openById} journals={relatedJournals} journalEnabled={status.allowedTypes.includes('journal')} onBeforeNavigate={leave}/></div>
   :status&&view==='gallery'&&type==='media'?<MediaGallery records={mediaEntries} onOpenRecord={openById}/>
   :status&&view==='board'&&type==='media'?<div className={s.contentView}><MediaBoard showSearch={false} filterKind={mediaBoardKind} records={mediaEntries} onOpenRecord={openById} onMoveRecord={(id,state)=>void move(id,state)} disabled={blocked||!!editor||!status.writable}/></div>
   :status&&view==='board'&&type==='career'?<div className={s.contentView}><CareerBoard records={careerEntries.filter(row=>rows.some(entry=>entry.id===row.id))} onOpenRecord={row=>openById(row.id)} onMoveRecord={(row,state)=>move(row.id,state)} disabled={blocked||!!editor||!status.writable}/></div>:status&&view==='resume'&&type==='career'?<div className={s.contentView}><label className={s.metric}>简历版本<select aria-label="简历版本" value={selectedResume?.id??''} disabled={!resumes.length} onChange={event=>setResumeId(event.target.value)}>{!selectedResume&&<option value="">暂无可预览版本</option>}{resumes.map(row=><option key={row.id} value={row.id}>{row.fields.title} · 版本 {row.revision}</option>)}</select></label><ResumePreview records={careerEntries} selected={selectedResume}/></div>:status&&view==='overview'&&type==='portfolio'?<div className={s.contentView}><PortfolioOverview records={portfolioEntries} onOpenRecord={row=>openById(row.id)} onCreateKind={status.writable&&!blocked?kind=>create(kind):undefined}/></div>:status&&type==='health'&&health.view==='training'?<TrainingCalendar records={healthEntries} onOpenRecord={openById}/>
   :status&&type==='health'&&health.view==='trend'?<>
     {trendSelection.metric&&<label className={s.metric}>查看指标<select value={trendSelection.metric} onChange={event=>health.setMetric(event.target.value as HealthMetric)}><HealthMetricOptions metrics={trendSelection.metrics}/></select></label>}
     <HealthTrendView trend={projectHealthTrend(healthEntries,trendSelection.metric??'waist')}
       emptyMessage={trendSelection.metric===null?'当前筛选没有围度记录。':undefined}/>
   </>:status&&<div className={s.grid} style={healthGridStyle} ref={bodySection?bodyGrid:undefined} onScrollCapture={bodySection?event=>{
      const viewport=event.target;
      if(restoringBodyScroll.current||!(viewport instanceof HTMLElement)||viewport.dataset.slot!=='data-grid-table-viewport')return;
      const top=viewport.getBoundingClientRect().top;
      const row=Array.from(viewport.querySelectorAll<HTMLElement>('tbody tr[data-row-id]')).find(value=>value.getBoundingClientRect().bottom>top);
      bodyScroll.current[bodySection]={top:viewport.scrollTop,rowId:row?.dataset.rowId,offset:row?row.getBoundingClientRect().top-top:0};
     }:undefined}><DataGridContainer><DataGrid table={table} recordCount={tableRows.length} i18n={{labels:{empty:emptyTable}}} tableLayout={{width:'fixed',headerSticky:true,columnsResizable:true,cellSelection:false}}><DataGridTableVirtual key={(health.bodySection??'')+(compactHealth?'compact':'standard')} height="100%" estimateSize={gridRowEstimate} overscan={8} scrollToRowIndex={focusRowIndex>=0?focusRowIndex:undefined}
      virtualizerOptions={health.bodySection?{
       ...compactHealthVirtualizerOptions,
       initialOffset:()=>bodyScroll.current[health.bodySection!]?.top??0,
      }:compactHealth?compactHealthVirtualizerOptions:undefined}/></DataGrid></DataGridContainer></div>}
 </>;
 return <div ref={root} className={s.workbench} data-personal-record-module={type}>
  {status&&type==='health'&&<HealthSectionNav section={health.section} onSection={health.setSection}/>}
  {status&&type==='health'&&health.section==='body'&&<BodySectionNav section={health.bodySection} onSection={health.setBodySection}/>}
  {status&&type==='health'&&health.section==='exercise'&&<ExerciseRecordFilters category={health.category} status={health.status} inTable={health.view==='table'} onCategory={health.setCategory} onStatus={health.setStatus}/>}
  {thoughtPopup?<>{feedback}{!editor&&verified!==false&&<div className={s.toolbar}>
   {busy&&<p role="status">正在核对思考编辑权限…</p>}
   {error&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void refresh()}>重新核对思考编辑权限</Button>}
   {(!mutation?.pending||!popupOwnsRequest(mutation.pending))&&
    <Button type="button" variant="ghost" disabled={busy} onClick={()=>{
     if(mutation?.phase==='uncertain'&&(!mutation.pending||!popupOwnsRequest(mutation.pending)))thoughtPopup.onDismiss();
     else closeEditor();
    }}>关闭思考编辑</Button>}
  </div>}</>:writeJournal?<><div className={s.toolbar}>
   {status?.writable===true&&verified!==false&&<Button type="button" disabled={blocked||awaitingJournalDay} onClick={()=>create()}>写日记</Button>}
   {!status&&error&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void refresh()}>重新读取日记编辑器</Button>}
   {thoughtRequested&&status&&!blocked&&!thoughtLaunched.current&&!thoughtAllowed&&
    <p role="status">当前没有新增思考权限。</p>}
   {status?.writable===true&&verified!==false&&<details className={s.personActions}>
   <summary>草稿</summary>
   <div className={s.toolbar} aria-label="本标签页的草稿">
    {localDrafts.filter(draft=>draft.kind==='journal'||thoughtAllowed).map(draft=>
     <Button key={draft.id} type="button" variant="outline" disabled={blocked} onClick={()=>resumeLocalDraft(draft)}>
      {draft.fields.title.trim()||(draft.kind==='thought'?'未命名思考':'未命名日记')}
     </Button>)}
    {!localDraftError&&!localDrafts.some(draft=>draft.kind==='journal'||thoughtAllowed)&&<p>本标签页没有草稿。</p>}
    {localDraftError&&<p role="status">{localDraftError}</p>}
   </div>
   </details>}
  </div>{feedback}<details className={s.personActions}><summary>管理日记</summary>{toolbar}{records}</details></>:<>{toolbar}{feedback}{records}</>}
  <Dialog open={!!editor&&verified!==false} onOpenChange={open=>{if(!open)closeEditor();}}><DialogContent container={thoughtPopup?undefined:root.current} className={s.dialog} showCloseButton={!blocked} onCloseAutoFocus={event=>{
   if(type==='person'||type==='media'){
    const trigger=editorTrigger.current;
    editorTrigger.current=null;
    // The virtual table can replace the opening button while the editor is open.
    const mediaId=type==='media'?trigger?.dataset.mediaRecord:undefined;
    const target=mediaId?root.current?.querySelector<HTMLButtonElement>('[data-media-record="'+CSS.escape(mediaId)+'"]'):trigger;
    if(!target?.isConnected||target.disabled)return;
    event.preventDefault();
    target.focus({preventScroll:true});
    return;
   }
   if(thoughtPopup?.assistant){event.preventDefault();return;}
   if(type!=='health')return;
   const id=healthTrigger.current,trigger=editorTrigger.current;
   if(!id&&!trigger)return;
   event.preventDefault();
   healthTrigger.current=null;
   editorTrigger.current=null;
   requestAnimationFrame(()=>{
    if(editorRef.current)return;
    if(trigger?.isConnected&&!trigger.disabled){
     trigger.focus({preventScroll:true});
     return;
    }
    if(!id)return;
    const row=root.current?.querySelector<HTMLElement>('[data-health-record="'+CSS.escape(id)+'"]');
    if(row)row.focus({preventScroll:true});
    else if(bodySection)setBodyFocus({id,section:bodySection});
   });
  }}><DialogTitle>{editor?.entry?'编辑':'新增'}{editor?.thought?'思考':title}</DialogTitle><DialogDescription className={s.description}>{editor?.thought?'保存后可在最近思考和记录中查看。':careerSection==='resume'?'引用已保存的职业经历与项目成果，整理和预览简历版本。':recordModuleDescriptions[type]}</DialogDescription>{fields&&<form onSubmit={event=>{event.preventDefault();void save();}}><fieldset disabled={blocked||!status?.writable} className={s.form}>
  <label>{type==='person'?'姓名':'标题'}<Input required={!optionalThoughtTitle}
   placeholder={optionalThoughtTitle?thoughtTitlePreview||'选填，默认使用正文首行':undefined}
   maxLength={240} value={fields.title} onChange={event=>setFields({...fields,title:event.target.value})}/></label>
  {writeJournal&&type==='journal'&&!editor?.thought&&<Button type="button" variant="outline" size="sm" disabled={fields.text.length>0}
   onClick={()=>{
    if(fields.text.length>0)return;
    setFields({...fields,text:journalRoutineTemplate});
    requestAnimationFrame(()=>{const body=journalBody.current;if(body){body.focus();const firstLine=journalRoutineTemplate.indexOf('\n\n')+1;body.setSelectionRange(firstLine,firstLine);}});
   }}>使用「计划／发生／总结」提纲</Button>}
  {writeJournal&&type==='journal'&&editor?.entry&&<div>
   <Button type="button" variant="outline" aria-pressed={journalAutosave} disabled={journalRevisionChanged||mutation?.phase==='rejected'}
    onClick={()=>{cancelAutosaveTimer();setJournalAutosave(!journalAutosave);setJournalSaveNotice('');}}>本篇正文自动保存</Button>
   <p>{journalRevisionChanged?'记录已有较新版本，请重新打开核对。':'仅在本次编辑开启。标题、日期和关联请手动保存。'}</p>
  </div>}
  <label>{type==='journal'?'正文':'备注'}<textarea ref={type==='journal'?journalBody:undefined} aria-label={type==='journal'?'正文':'备注'} required={type==='journal'} rows={type==='journal'?8:3} maxLength={16384} value={fields.text}
   onCompositionStart={type==='journal'?()=>{cancelAutosaveTimer();setJournalComposing(true);}:undefined}
   onCompositionEnd={type==='journal'?()=>setJournalComposing(false):undefined}
   onChange={event=>setFields({...fields,text:event.target.value})}/></label><label>记录日期<input type="date" value={fields.occurredOn??''} onChange={event=>setFields({...fields,occurredOn:event.target.value||null})}/></label>
  {type==='person'&&<PersonFields value={fields.personal as PersonPersonal} options={options} onChange={personal=>setFields({...fields,personal})}/>}
  {type==='health'&&<><label>记录类型<select value={(fields.personal as HealthPersonal).healthKind} disabled={!!editor?.entry} onChange={event=>{const next=emptyHealthFields(event.target.value as HealthPersonal['healthKind'],zone());setFields({...fields,personal:next.personal});}}>{Object.entries(healthKindLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><HealthFields value={fields.personal as HealthPersonal} lockKind={!!editor?.entry} onChange={personal=>setFields({...fields,personal})}/></>}
  {novelTopicRequired&&<p role="status" className={s.description}>{options.topic.some(isNovelTopic)
   ?'请将作品类型设为书籍，并在「作品来源与关联」选择一个网文／小说主题后保存。'
   :<>当前没有可用的网文／小说主题。{status?.allowedTypes.includes('topic')
    ?<>请先<Link className="underline underline-offset-2" href="/personal/edit?type=topic" prefetch={false}
      onNavigate={navigationGuard?undefined:event=>{if(!leave())event.preventDefault();}}>打开主题录入</Link>核对或登记已确认的主题，再返回书架新增。</>
    :'标签可用后，请刷新书架再新增。'}</>}</p>}
  {type==='media'&&<MediaFields value={fields.personal as MediaPersonal} options={options} lockKind={lockMediaKind} onChange={personal=>setFields({...fields,personal})}/>}
  {type==='career'&&<CareerFields value={fields.personal as CareerPersonal} options={options} kinds={careerSection==='career'?careerKinds.filter(kind=>kind!=='resume'):undefined} lockKind={!!editor?.entry||careerSection==='resume'} onChange={personal=>setFields({...fields,personal})}/>}
  {type==='portfolio'&&<><label>持有类别<select aria-label="持有类别" disabled={!!editor?.entry} value={(fields.personal as PersonalPortfolio).portfolioKind} onChange={event=>setFields({...fields,personal:emptyPortfolioPersonal(event.target.value as PortfolioKind)})}>{portfolioKinds.map(kind=><option key={kind} value={kind}>{portfolioKindLabels[kind]}</option>)}</select></label><PortfolioFields value={fields.personal as PersonalPortfolio} options={options} onChange={personal=>setFields({...fields,personal})}/></>}
  {type==='journal'&&!editor?.thought&&<div className={s.relations}><RelationFields value={links} options={options} onChange={next=>setFields({...fields,personal:{type:'journal',links:{...next,people:links.people}} as JournalPersonal})}/>{peoplePins(links.people)}</div>}
  {editor?.thought&&<div className={s.relations}>
   <label>思考标签<select
    value={thoughtTopics.some(item=>thoughtTopicKey(item.pin)===thoughtSelection)?thoughtSelection:''}
    disabled={!thoughtAllowed||editor.thoughtNeedsReview||!thoughtTopics.length}
    onChange={event=>{
     const selected=thoughtTopics.find(item=>thoughtTopicKey(item.pin)===event.target.value);
     setFields({...fields,personal:{type:'journal',links:{...emptyLinks(),topics:selected?[selected.pin]:[]}}});
    }}>
    <option value="">选择已有标签</option>
    {thoughtTopics.map(({pin,title})=><option key={pin.id} value={thoughtTopicKey(pin)}>
     {title} · 版本 {pin.revision}{thoughtTopics.some(item=>item.title===title&&item.pin.id!==pin.id)?' · '+pin.id.slice(-8):''}
    </option>)}
   </select></label>
   {!thoughtTopics.length&&thoughtAllowed&&<p className={s.description}>你可以先填写内容。<Link href="/personal/edit?type=topic" target="_blank" rel="noopener" prefetch={false}>打开标签录入</Link>，新建名为「思考」的标签，返回后重新核对。</p>}
   <Button type="button" variant="outline" onClick={()=>void recheckThoughtTopics()}>重新核对标签</Button>
  </div>}
  <div className={s.actions}><Button type="button" variant="outline" onClick={closeEditor}>{editor?.localDraftId?'关闭编辑':'取消'}</Button><Button type="submit" disabled={novelTopicRequired||(editor?.thought&&!thoughtSaveReady)}>保存</Button></div></fieldset></form>}
  {type==='journal'&&<>
   {journalSaveNotice&&<p role="status">{journalSaveNotice}</p>}
   {error&&<p role="alert" className={s.error}>{error}</p>}
   {localDraftError&&<p role="status">{localDraftError}</p>}
   {mutation?.error&&<p role="alert">{mutation.error}</p>}
   {mutation?.phase==='saving'&&<div className={s.recovery}><p role="status">正在等候保存回执。</p><Button type="button" variant="outline" onClick={()=>session.current?.cancel()}>停止等待并保留原请求</Button></div>}
   {recovery}
  </>}
  {careerRecord?.fields.personal.careerKind==='opportunity'&&<CareerMatch record={careerRecord} records={careerEntries}/>} {history.length>0&&<details><summary>历史版本（{history.length}）</summary><ol>{history.map(entry=><li key={entry.revision}>版本 {entry.revision} · {entry.updatedAt}<pre>{JSON.stringify(recordFields(entry,type),null,2)}</pre></li>)}</ol></details>}</DialogContent></Dialog>
 </div>;
}
