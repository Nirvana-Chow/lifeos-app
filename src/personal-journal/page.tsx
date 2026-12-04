'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {useCallback,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {useActiveContentGuard} from '../personal-candidate/workspace-route-context';
import {PrivacyBoundary,useOwnerPageVerification} from '../personal-candidate/privacy';
import {LifeOSWorkspace} from '../ui-review/workspace';
import {useOwnerModules} from '../ui-review/owner-module-navigation';
import {Button} from '../ui-review/ui/button';
import {useDeviceSessionActive} from '../session-duration/guard';
import {PersonalRecordWorkbench} from '../personal-candidate/record-workbench';
import type {JournalBinding} from './history';
import {JournalHistoryPanel} from './history-panel';
import s from './history.module.css';

const LongNotes=dynamic(()=>import('../personal-article/workspace').then(module=>module.ArticleWorkspace),{
 loading:()=> <p role="status">正在打开长文笔记…</p>,
});

function replaceRecordsUrl(url:URL){
 const state=window.history.state;
 // Update Next's query state without losing LifeOS's history metadata.
 window.history.replaceState(null,'',url.pathname+url.search+url.hash);
 if(state)window.history.replaceState({...state,...window.history.state},'');
}

function RecordsContent({guard,mayLeave}:{guard:RefObject<(()=>boolean)|null>;mayLeave:()=>boolean}){
 const query=useSearchParams();
 const record=query.get('record');
 const composeThought=query.get('compose')==='thought'&&!query.has('record');
 const ownerVerified=useOwnerPageVerification();
 const deviceActive=useDeviceSessionActive();
 const {links}=useOwnerModules(ownerVerified===true&&deviceActive,null);
 const articleAvailable=links.some(link=>link.id==='article');
 const [notesOpen,setNotesOpen]=useState(false);
 const [memoSource,setMemoSource]=useState<JournalBinding|null>(null);
 const [recordLink,setRecordLink]=useState(record);
 const acceptedHref=useRef<string|null>(null);
 const observedRecord=useRef(record);
 const journalGuard=useRef<(()=>boolean)|null>(null);
 const notesGuard=useRef<(()=>boolean)|null>(null);
 const selectedGuard=notesOpen?notesGuard:journalGuard;
 useLayoutEffect(()=>{
  const leave=()=>selectedGuard.current?.()!==false;
  guard.current=leave;
  return()=>{if(guard.current===leave)guard.current=null;};
 },[guard,selectedGuard]);
 const consumeThoughtLink=useCallback(()=>{
  setMemoSource(null);
  const url=new URL(window.location.href);
  if(url.searchParams.get('compose')!=='thought')return;
  url.searchParams.delete('compose');
  window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash);
 },[]);
 useEffect(()=>{
  if(!deviceActive||ownerVerified===false)setMemoSource(null);
 },[deviceActive,ownerVerified]);
 useEffect(()=>{
  if(composeThought&&notesOpen&&mayLeave())setNotesOpen(false);
 },[composeThought,notesOpen,mayLeave]);
 useEffect(()=>{
  const url=new URL(window.location.href);
  if(acceptedHref.current===null)acceptedHref.current=url.href;
  if(observedRecord.current===record||url.searchParams.get('record')!==record)return;
  observedRecord.current=record;
  if(url.href===acceptedHref.current)return;
  if(record&&!mayLeave()){
   replaceRecordsUrl(new URL(acceptedHref.current));
   return;
  }
  acceptedHref.current=url.href;
  setMemoSource(null);
  setRecordLink(record);
  if(record)setNotesOpen(false);
 },[mayLeave,record]);
 const closeRecordLink=useCallback(()=>{
  const url=new URL(window.location.href);
  if(!url.searchParams.has('record'))return;
  url.searchParams.delete('record');
  acceptedHref.current=url.href;
  setRecordLink(null);
  replaceRecordsUrl(url);
 },[]);
 function selectNotes(open:boolean){
  if(notesOpen===open||!mayLeave())return;
  if(open)acceptedHref.current=window.location.href;
  setMemoSource(null);
  setNotesOpen(open);
 }
 return <div className={s.page}>
  {(articleAvailable||notesOpen)&&<div role="group" aria-label="记录内容">
   <Button variant={notesOpen?'ghost':'secondary'} type="button" aria-pressed={!notesOpen} onClick={()=>selectNotes(false)}>日记与思考</Button>
   <Button variant={notesOpen?'secondary':'ghost'} type="button" aria-pressed={notesOpen}
     disabled={!articleAvailable||composeThought} onClick={()=>selectNotes(true)}>长文笔记</Button>
  </div>}
  {notesOpen?<LongNotes embedded navigationGuard={notesGuard}/>:
   <JournalHistoryPanel recordLink={recordLink} onRecordLinkClose={closeRecordLink} onBeforeOpen={mayLeave}
    onComposeMemo={deviceActive&&ownerVerified!==false&&!composeThought?binding=>{if(mayLeave())setMemoSource(binding);}:undefined}
    renderEditor={(onSaved,journalDay,binding)=><PersonalRecordWorkbench type="journal" navigationGuard={journalGuard} writeJournal
     journalDay={journalDay} onJournalSaved={onSaved} onThoughtLaunch={consumeThoughtLink}
     composeThought={composeThought||Boolean(deviceActive&&ownerVerified!==false&&memoSource&&binding&&
      memoSource.ownerId===binding.ownerId&&memoSource.spaceId===binding.spaceId)}/>}
    activityLink={<Link href="/personal/activity" onNavigate={event=>{if(!mayLeave())event.preventDefault();}}>查看每日活动 · 记录与开发</Link>}/>}
 </div>;
}

/** Records shares one navigation boundary across the current editors. */
export function JournalRecordPage({protect=false}:{protect?:boolean}={}){
 const guard=useRef<(()=>boolean)|null>(null);
 const mayLeave=useCallback(()=>guard.current?.()!==false,[]);
 const embedded=useActiveContentGuard(mayLeave);
 const content=<RecordsContent guard={guard} mayLeave={mayLeave}/>;
 if(embedded)return content;
 const legacy=<LifeOSWorkspace desktopNavigation state={{status:'unknown'}} access={{authenticated:true,writable:null,loginAllowed:true}} contentPage={{wide:true,title:'记录',content}} onBeforeNavigate={mayLeave}/>;
 return protect?<PrivacyBoundary>{legacy}</PrivacyBoundary>:legacy;
}
