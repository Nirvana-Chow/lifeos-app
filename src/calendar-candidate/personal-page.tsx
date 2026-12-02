'use client';
import {useRef} from 'react';
import {LifeOSWorkspace} from '../ui-review/workspace';
import {PersonalCalendarWorkbench} from './personal-workbench';
export function PersonalCalendarPage({recordId,returnHref}:{recordId?:string;returnHref?:string}){const guard=useRef<(()=>boolean)|null>(null);return<LifeOSWorkspace desktopNavigation state={{status:'unknown'}} access={{authenticated:true,writable:null,loginAllowed:true}} contentPage={{wide:true,title:'日程',content:<PersonalCalendarWorkbench navigationGuard={guard} initialRecordId={recordId} returnHref={returnHref}/>}} onBeforeNavigate={()=>guard.current?.()!==false}/>;}
