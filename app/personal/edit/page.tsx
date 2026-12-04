import {OwnerPageReadUnavailable} from '../../../src/session-duration/guard';
import {personalLoginHref} from '../../../src/session-duration/client';
import {keyManagementFlag} from '../../../src/agent-api/key-management-config';
import {headers} from 'next/headers';
import {redirect} from 'next/navigation';
import {readPlatformPagePrincipal,readPlatformPasswordCapability,readPlatformLoginCapability} from '../../../src/platform/runtime';
import {LivePersonalWorkspace} from '../../../src/personal-candidate/live-workspace';
import {FocusedPersonalWorkspace} from '../../../src/personal-candidate/focused-workspace';
import type {PersonalType} from '../../../src/personal-candidate/config';
import {validateId} from '../../../src/platform/domain';

export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 工作台',robots:{index:false,follow:false}};
export default async function Page({searchParams}:{searchParams:Promise<{type?:string;id?:string;from?:string|string[]}>}){
 let principal=null;
 try{principal=await readPlatformPagePrincipal(await headers(),{distinguishUnavailable:true});}
 catch{return <OwnerPageReadUnavailable/>;}
 const q=await searchParams;
 if(!principal)redirect(personalLoginHref('/personal/edit',q));
 const type=['todo','journal','project','domain','topic'].includes(q.type??'')?q.type as PersonalType:'todo';
 if(type==='todo')return <LivePersonalWorkspace passwordEnabled={await readPlatformPasswordCapability()} ownerAlias={(await readPlatformLoginCapability()).ownerAlias} showApiKeys={process.env[keyManagementFlag]==='1'} initialPage="tasks" initialTaskId={q.id} initialCreateTask={q.id===undefined}/>;
 let id:string|undefined;
 try{if(q.id)id=validateId(q.id);}catch{}
 return <FocusedPersonalWorkspace initialType={type} initialId={id} fromTasks={type==='project'&&!!id&&q.from==='tasks'&&Object.keys(q).length===3}/>;
}
