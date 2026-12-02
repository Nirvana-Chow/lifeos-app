'use client';
import {useEffect,useState} from 'react';
import {FileDown,FolderCheck,FolderGit2,NotebookPen,HeartPulse,Users,Wallet,BookOpen,ChefHat,BriefcaseBusiness,FileText,Landmark,Map as MapIcon,MessageSquare,History} from 'lucide-react';
import {ownerModules,verifiedModuleScope,type OwnerModuleLink} from './owner-modules';
import {supportJSON} from './requirement-support-hooks';
import {PersonalSearchDialogTrigger} from '../personal-search/dialog';
import {ScheduleNavigationIcon,SearchNavigationIcon} from '../workbench/navigation-icons';
const icons={'project-reports':FileText,'file-handoffs':FileDown,'storage-review':FolderCheck,'development-projects':FolderGit2,search:SearchNavigationIcon,cooking:ChefHat,article:FileText,media:BookOpen,career:BriefcaseBusiness,resume:FileText,portfolio:Landmark,journal:NotebookPen,health:HeartPulse,people:Users,finance:Wallet,calendar:ScheduleNavigationIcon,roadmap:MapIcon,feedback:MessageSquare,updates:History};
/** Status composes existing owner capabilities; it grants no write authority. */
export function useOwnerModules(enabled:boolean,scope:string|null){
 const [value,setValue]=useState<unknown>(null),[path,setPath]=useState('');
 const [checking,setChecking]=useState(false),[readRevision,setReadRevision]=useState(0);
 useEffect(()=>{
  let alive=true,generation=0,pending:AbortController|undefined;
  setValue(null);setChecking(false);
  if(!enabled)return;
  const hide=()=>{generation++;pending?.abort();pending=undefined;setValue(null);setChecking(false);};
  const check=async()=>{
   if(pending||document.visibilityState==='hidden')return;
   const controller=new AbortController();
   pending=controller;
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8_000)]);
   const token=++generation;
   setValue(null);setChecking(true);
   try{
    const next=await supportJSON('status',signal);
    signal.throwIfAborted();
    if(alive&&token===generation){setValue(next);setPath(window.location.pathname);setReadRevision(revision=>revision+1);}
   }catch{/* Closed/unknown status exposes no links or private notice. */}
   finally{if(alive&&token===generation){pending=undefined;setChecking(false);}}
  };
  const visible=()=>{if(document.visibilityState==='hidden')hide();else void check();};
  void check();window.addEventListener('focus',check);window.addEventListener('pageshow',check);window.addEventListener('pagehide',hide);document.addEventListener('visibilitychange',visible);
  return()=>{alive=false;generation++;pending?.abort();window.removeEventListener('focus',check);window.removeEventListener('pageshow',check);window.removeEventListener('pagehide',hide);document.removeEventListener('visibilitychange',visible);};
 },[enabled,scope]);
 const verifiedScope=enabled?verifiedModuleScope(value):null;
 const status=value as {writable?:unknown;allowedTypes?:unknown}|null;
 const canAddThought=!checking&&scope!==null&&verifiedScope===scope&&status?.writable===true&&
  Array.isArray(status.allowedTypes)&&status.allowedTypes.includes('journal')&&status.allowedTypes.includes('topic');
 return {links:enabled?ownerModules(value,scope):[],scope:verifiedScope,path,checking:enabled&&checking,readRevision,canAddThought};
}
export function OwnerModuleLinks({links,path,collapsed}:{links:OwnerModuleLink[];path:string;collapsed:boolean}){return <>{links.map(link=>{const Icon=icons[link.id];if(link.id==='search')return <PersonalSearchDialogTrigger key={link.id} href={link.href} aria-label={link.label} title={collapsed?link.label:undefined} data-workspace-nav><Icon size={19} aria-hidden="true"/><span>{link.label}</span></PersonalSearchDialogTrigger>;return <a key={link.id} href={link.href} aria-label={link.label} title={collapsed?link.label:undefined} data-workspace-nav aria-current={path===link.href?'page':undefined}><Icon size={19}/><span>{link.label}</span></a>;})}</>;}
