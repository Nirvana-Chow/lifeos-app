'use client';
import {useRef} from 'react';
import {useRouter} from 'next/navigation';
import {LifeOSWorkspace} from '../ui-review/workspace';
import type {CookingPlanRecipe} from '../cooking/plan-editor';
import {PersonalCalendarWorkbench} from './personal-workbench';
export function PersonalCalendarPage({recordId,returnHref,cookingPlanEnabled=false,plannedRecipe}:{
 recordId?:string;returnHref?:string;cookingPlanEnabled?:boolean;plannedRecipe?:CookingPlanRecipe;
}){
 const guard=useRef<(()=>boolean)|null>(null),router=useRouter();
 const cookingPlan=cookingPlanEnabled?{enabled:true,recipe:plannedRecipe,
  onDismiss:()=>router.replace('/personal/schedule'),
  onSaved:(id:string)=>router.replace('/personal/schedule?record='+id),
 }:undefined;
 return <LifeOSWorkspace desktopNavigation state={{status:'unknown'}} access={{authenticated:true,writable:null,loginAllowed:true}}
  contentPage={{wide:true,title:'日程',content:<PersonalCalendarWorkbench navigationGuard={guard} initialRecordId={recordId}
   returnHref={returnHref} cookingPlan={cookingPlan}/>}} onBeforeNavigate={()=>guard.current?.()!==false}/>;
}
