'use client';
import {useContext,useLayoutEffect,useRef} from 'react';
import type {SettingsPanel,WorkspacePage} from '../ui-review/contract';
import {WorkspaceRouteContext,type TaskShellFrame} from './workspace-route-context';
import {LifeOSWorkspace} from '../ui-review/workspace';
import {ConnectedPersonalWorkspace} from './connected-workspace';
import {AccountApiKeys} from './account-api-keys';
import {ClassificationReview} from './classification-review';
import {TaskClassificationPreviewDialog} from './task-classification-preview';
import {DeviceSessionsSettings} from '../session-duration/settings';
import {PasswordPage} from './password-page';
import {TaskStatusBatchContext} from './task-status-batch-context';
type WorkspaceOptions={showApiKeys?:boolean;passwordEnabled?:boolean;ownerAlias?:string};
type LiveOptions=WorkspaceOptions&{initialPage?:WorkspacePage;initialModal?:'settings'|'classification';initialSettingsPanel?:SettingsPanel;initialClassificationPlanId?:string;initialTaskId?:string;initialCreateTask?:boolean};

export function PersonalWorkspaceView({showApiKeys=false,passwordEnabled=false,ownerAlias,taskStatusBatch=null,...props}:TaskShellFrame){
 const classificationCloseGuard=useRef<(()=>boolean)|null>(null);
 const settingsCloseGuard=useRef<(()=>boolean)|null>(null);
 return <TaskStatusBatchContext.Provider value={taskStatusBatch}><LifeOSWorkspace desktopNavigation flatTaskLabels {...props}
  renderTaskClassificationPreview={(container,canOpen,scope)=><TaskClassificationPreviewDialog {...{container,canOpen,scope}}/>} syncUrl
  classificationCloseGuard={classificationCloseGuard}
  renderClassification={(planId,onClose,onPlanChange,container)=><ClassificationReview key={planId} {...{planId,onClose,onPlanChange,container}} closeGuard={classificationCloseGuard}/>} settingsCloseGuard={settingsCloseGuard}
  availableSettingsPanels={showApiKeys?['security','api-keys']:['security']}
  renderSettingsPanel={panel=>panel==='security'?<><h2>安全与密码</h2><PasswordPage enabled={passwordEnabled} ownerAlias={ownerAlias} changeOnly embedded closeGuard={settingsCloseGuard}/><DeviceSessionsSettings/></>:
   panel==='api-keys'&&showApiKeys?<><h2>API 密钥</h2><AccountApiKeys embedded closeGuard={settingsCloseGuard}/></>:<p role="status">此设置尚未启用。</p>}/></TaskStatusBatchContext.Provider>;
}

function PublishTaskFrame({publish,frame}:{publish:(frame:TaskShellFrame|null)=>void;frame:TaskShellFrame}){
 useLayoutEffect(()=>{publish(frame);},[publish,frame]);
 useLayoutEffect(()=>()=>publish(null),[publish]);
 return null;
}

export function LivePersonalWorkspace({initialTaskId,initialCreateTask,...options}:LiveOptions){
 const route=useContext(WorkspaceRouteContext);
 return <ConnectedPersonalWorkspace initialTaskId={initialTaskId} initialCreateTask={initialCreateTask}>
  {props=>route?<PublishTaskFrame publish={route.publishTaskFrame} frame={{...props,...options}}/>:
   <PersonalWorkspaceView {...props} {...options}/>}
 </ConnectedPersonalWorkspace>;
}
