'use client';
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {checkOwnerPageAccess} from '../session-duration/client';
import {flushSync} from 'react-dom';
import {taskWorkspaceOwnerRechecked} from './task-read-recovery';
export const OwnerPageVerification=createContext<boolean|null>(null);
export const OwnerSessionRecheck=createContext<(()=>void)|null>(null);
export function useOwnerPageVerification(){return useContext(OwnerPageVerification);}

/** Conceal cached children before background/back navigation; reveal only after
 * a fresh server owner check. No client supplied identity is trusted. */
export function PrivacyBoundary({children}:{children:ReactNode}){
 const managed=useOwnerPageVerification();
 return managed===null?<StandalonePrivacyBoundary>{children}</StandalonePrivacyBoundary>:children;
}

function StandalonePrivacyBoundary({children}:{children:ReactNode}){
 const[phase,setPhase]=useState<'active'|'checking'|'unavailable'>('active');
 const retry=useRef<(()=>void)|null>(null);
 useEffect(()=>{
  let alive=true,generation=0,checkedThisResume=false;
  let ownerRead:AbortController|null=null;
  const abortOwnerRead=()=>{
   ownerRead?.abort();
   ownerRead=null;
  };
  const hide=()=>{
   generation++;
   checkedThisResume=false;
   abortOwnerRead();
   setPhase('checking');
   document.documentElement.style.visibility='hidden';
  };
  const check=async(trigger:'resume'|'requested'|'manual')=>{
   // Browsers can report both visibilitychange and pageshow for one return.
   if(document.visibilityState==='hidden'||(trigger==='resume'&&checkedThisResume))return;
   if(ownerRead){
    if(trigger!=='requested')return;
    abortOwnerRead();
   }
   checkedThisResume=true;
   const taskPage=trigger==='manual'&&window.location.pathname==='/personal'?window.location.href:null;
   const token=++generation,read=new AbortController();
   ownerRead=read;
   setPhase('checking');
   const result=await checkOwnerPageAccess((input,init)=>fetch(input,{
    ...init,signal:init?.signal?AbortSignal.any([init.signal,read.signal]):read.signal,
   }));
   if(!alive||token!==generation)return;
   ownerRead=null;
   if(result==='locked'){window.location.replace('/login');return;}
   if(result==='unavailable'){setPhase('unavailable');return;}
   if(taskPage===window.location.href)window.dispatchEvent(new Event(taskWorkspaceOwnerRechecked));
   document.documentElement.style.visibility='';
   setPhase('active');
  };
  // The record editor dispatches a plain Event to request a new check after
  // authorization failures. Native PageTransitionEvents mark a resume.
  const pageShow=(event?:Event)=>void check(event&& !('persisted' in event)?'requested':'resume');
  const visibility=()=>{if(document.visibilityState==='hidden')hide();else void check('resume');};
  retry.current=()=>void check('manual');
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',pageShow);
  document.addEventListener('visibilitychange',visibility);
  return()=>{
   alive=false;
   abortOwnerRead();
   retry.current=null;
   window.removeEventListener('pagehide',hide);
   window.removeEventListener('pageshow',pageShow);
   document.removeEventListener('visibilitychange',visibility);
   document.documentElement.style.visibility='';
  };
 },[]);
 return <><div hidden={phase!=='active'} inert={phase!=='active'}>
   <OwnerPageVerification.Provider value={phase==='active'}>{children}</OwnerPageVerification.Provider>
  </div>
  {phase!=='active'&&<section style={{visibility:'visible'}}>
   <p role="status">{phase==='checking'?'正在重新核对私人空间…':'暂时无法核对登录状态。私人页面已隐藏。'}</p>
   {phase==='unavailable'&&<button type="button" onClick={()=>retry.current?.()}>重新核对</button>}
  </section>}
 </>;
}
export function LogoutButton({beforeLogout,onConfirmed,className,icon}:{beforeLogout?:()=>boolean;onConfirmed?:()=>void;className?:string;icon?:ReactNode}={}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function logout(){
  if(busy||beforeLogout?.()===false)return;
  setBusy(true);setError('');
  try{
   const response=await fetch('/api/platform/auth/sign-out',{
    method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}',
   });
   if(!response.ok)throw Error();
  }catch{
   setError('退出未获服务端确认，请重试。');setBusy(false);
   return;
  }
  // Remove private content and let its editor guards clean up before leaving.
  if(onConfirmed)flushSync(onConfirmed);
  window.location.replace('/login');
 }
 return <><button type="button" className={className} aria-label={icon?'退出登录':undefined}
  title={icon?'退出登录':undefined} data-workspace-nav={icon?'':undefined}
  aria-busy={busy||undefined} disabled={busy} onClick={logout}>
  {icon??(busy?'正在退出…':'退出')}
 </button>{error&&<span role="alert">{error}</span>}</>;
}
