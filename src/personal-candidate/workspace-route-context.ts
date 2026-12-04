'use client';
import {createContext,useContext,useLayoutEffect,type RefObject} from 'react';
import type {LifeOSWorkspaceProps} from '../ui-review/contract';
import type {TaskStatusBatchAccess} from './task-status-batch-context';
import {isTaskProjectLocation} from './project-detail-href.ts';

export const businessRecordWorkspaceTitles={
 '/personal/career':'职业','/personal/resume':'简历','/personal/media':'书影音','/personal/portfolio':'账户资产投资',
} as const;
type BusinessRecordWorkspacePath=keyof typeof businessRecordWorkspaceTitles;
export function isBusinessRecordWorkspaceRoute(path:string|undefined):path is BusinessRecordWorkspacePath{
 return path!==undefined&&Object.hasOwn(businessRecordWorkspaceTitles,path);
}
export type WorkspaceRoutePath='/personal'|'/personal/journal'|'/personal/storage-review'|'/personal/finance'|'/personal/edit'|BusinessRecordWorkspacePath;
export function isWorkspaceRoute(path:string,query?:URLSearchParams):path is WorkspaceRoutePath{
 return path==='/personal'||path==='/personal/journal'||path==='/personal/storage-review'||path==='/personal/finance'
  ||isBusinessRecordWorkspaceRoute(path)||!!query&&isTaskProjectLocation(path,query);
}
export type OpenTaskProject=(projectId:string,taskId:string,trigger:HTMLAnchorElement)=>boolean;
export type WorkspaceRoute={path:WorkspaceRoutePath;push:(href:string)=>void;openTaskProject?:RefObject<OpenTaskProject|null>};
export type TaskShellFrame=LifeOSWorkspaceProps&{showApiKeys?:boolean;passwordEnabled?:boolean;ownerAlias?:string;taskStatusBatch?:TaskStatusBatchAccess|null};
export const WorkspaceRouteContext=createContext<{
 activeContentGuard:RefObject<(()=>boolean)|null>;
 openTaskProject:RefObject<OpenTaskProject|null>;
 publishTaskFrame:(frame:TaskShellFrame|null)=>void;
}|null>(null);


export function useActiveContentGuard(mayLeave:()=>boolean){
 const route=useContext(WorkspaceRouteContext);
 const slot=route?.activeContentGuard;
 useLayoutEffect(()=>{
  if(!slot)return;
  slot.current=mayLeave;
  return()=>{if(slot.current===mayLeave)slot.current=null;};
 },[slot,mayLeave]);
 return route!==null;
}
