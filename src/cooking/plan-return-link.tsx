'use client';

import {useLayoutEffect,useState} from 'react';
import Link from 'next/link';
import {readPersonalCalendarStatus} from '../calendar-candidate/personal-client';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
import {readCookingPlan} from './plan-client';
import styles from './workspace.module.css';

export function CookingPlanReturnLink({eventId,ownerId,recipeId,sourceUrl}:{
  eventId:string;ownerId:string;recipeId:string;sourceUrl:string;
}){
  const active=useOwnerPageVerification()===true;
  const key=JSON.stringify([eventId,ownerId,recipeId,sourceUrl]);
  const [verified,setVerified]=useState<string|null>(null);

  useLayoutEffect(()=>{
    setVerified(null);
    if(!active)return;
    const abort=new AbortController();
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(8000)]);
    const fetcher:typeof fetch=(input,init)=>fetch(input,{...init,signal});
    void (async()=>{
      const binding=await readPersonalCalendarStatus(fetcher);
      if(signal.aborted||!binding.configured||binding.ownerId!==ownerId)return;
      const {plan,recipeHref}=await readCookingPlan(fetcher,binding,eventId);
      if(!signal.aborted&&plan.recipe.id===recipeId&&plan.recipe.sourceUrl===sourceUrl&&recipeHref==='/personal/cooking/'+recipeId)
        setVerified(key);
    })().catch(()=>{});
    return()=>abort.abort();
  },[active,eventId,key,ownerId,recipeId,sourceUrl]);

  if(!active||verified!==key)return null;
  return <Link className={styles.recipeLink} href={'/personal/schedule?'+new URLSearchParams({record:eventId})}>返回这条日程</Link>;
}
