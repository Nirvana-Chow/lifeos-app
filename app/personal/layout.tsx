import {lifeOSInstallMetadata} from '../../src/ui-review/install-metadata';
import type {ReactNode} from 'react';
import {PersistentPersonalWorkspace} from '../../src/personal-candidate/persistent-workspace';
import {readPlatformLoginCapability} from '../../src/platform/runtime';
import {readPersonalPagePrincipal} from '../../src/platform/personal-page-principal';
import {DeviceSessionGuard} from '../../src/session-duration/guard';
import {workspaceLayoutInitializationScript} from '../../src/workbench/workspace-layout';
import {WorkspaceViewport} from '../../src/workbench/workspace-viewport';

export const metadata=lifeOSInstallMetadata;

export default async function Layout({children}: {children: ReactNode}) {
  const [capability,principal]=await Promise.all([
    readPlatformLoginCapability(),
    readPersonalPagePrincipal().catch(()=>null),
  ]);
  const content=principal?<PersistentPersonalWorkspace ownerId={principal.userId}>{children}</PersistentPersonalWorkspace>:children;
  return <>
    <script dangerouslySetInnerHTML={{__html: workspaceLayoutInitializationScript}}/>
    <WorkspaceViewport/>
    {capability.sessionDuration||capability.mode==='personal'?<DeviceSessionGuard capability={capability} mountedOwnerId={principal?.userId}>{content}</DeviceSessionGuard>:content}
  </>;
}
