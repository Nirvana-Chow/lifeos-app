'use client';

import {useRef} from 'react';
import {LifeOSWorkspace} from '../ui-review/workspace';
import type {PersonalType} from './config';
import {PersonalWorkspace,personalWorkspaceLabels} from './workspace';
import {useActiveContentGuard} from './workspace-route-context';

export function FocusedPersonalWorkspace({initialType,initialId,fromTasks=false}: {initialType:PersonalType;initialId?:string;fromTasks?:boolean}) {
  const guard=useRef<(()=>boolean)|null>(null);
  const hosted=useActiveContentGuard(()=>guard.current?.()!==false);
  const editor=<PersonalWorkspace initialType={initialType} initialId={initialId}
    returnHref={fromTasks?'/personal?page=tasks':'/personal'} returnLabel={fromTasks?'返回事项':undefined} focused navigationGuard={guard}/>;
  if(hosted&&fromTasks)return editor;

  return <LifeOSWorkspace desktopNavigation
    state={{status:'unknown'}}
    access={{authenticated:true,writable:null,loginAllowed:true}}
    onBeforeNavigate={()=>guard.current?.()!==false}
    contentPage={{title:personalWorkspaceLabels[initialType],content:
      editor,
    }}
  />;
}
