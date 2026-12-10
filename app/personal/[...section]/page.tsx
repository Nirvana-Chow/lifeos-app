import {OwnerPageReadUnavailable} from '../../../src/session-duration/owner-page-read-unavailable';
import {personalLoginHref} from '../../../src/session-duration/client';
import {PersonalSearchPage} from '../../../src/personal-search/page';
import {personRecordId} from '../../../src/personal-people/journal-links';
import {PersonalRecordPage} from '../../../src/personal-candidate/record-page';
import {PersonalCalendarPage} from '../../../src/calendar-candidate/personal-page';
import {PersonalFinancePage} from '../../../src/personal-finance/page';
import {headers} from 'next/headers';
import {redirect,notFound} from 'next/navigation';
import {readPlatformPagePrincipal} from '../../../src/platform/runtime';
import {resolvePrivateModule,privateHrefs} from '../../../src/workbench/private-navigation';
import {WorkbenchShell} from '../../../src/workbench/shell';
import {BasicWorkspace,DraftEditor} from '../../../src/workbench/draft-workspace';
import {DomainPage} from '../../../src/workbench/domain';
import {LifeOSWorkspace} from '../../../src/ui-review/workspace';
import {PrivacyBoundary} from '../../../src/personal-candidate/privacy';

export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 私人工作台',robots:{index:false,follow:false}};
export default async function Page({params,searchParams}:{params:Promise<{section:string[]}>;searchParams:Promise<{q?:string;type?:string;id?:string;record?:string;from?:string|string[];to?:string|string[];monthDay?:string|string[];searchPage?:string|string[]}>}){
 const module=resolvePrivateModule((await params).section);
 const finance=module?.id==='finance';
 let principal=null;
 try{principal=await readPlatformPagePrincipal(await headers(),{distinguishUnavailable:finance});}
 catch{if(finance)return <OwnerPageReadUnavailable/>;}
 if(!principal)redirect(finance?personalLoginHref(module.href,await searchParams):'/login');
 if(!module)notFound();
 if(module.id==='records')redirect('/personal/journal');
 if(module.id==='search'){const q=await searchParams;return <PrivacyBoundary><PersonalSearchPage query={q.q} type={q.type} id={q.id} from={q.from} to={q.to} monthDay={q.monthDay} searchPage={q.searchPage}/></PrivacyBoundary>;}
 if(module.id==='schedule')return <PrivacyBoundary><PersonalCalendarPage/></PrivacyBoundary>;
 if(module.id==='people')return <PrivacyBoundary><PersonalRecordPage type="person" linkedPersonId={personRecordId((await searchParams).record)??undefined}/></PrivacyBoundary>;
 if(module.id==='health'||module.id==='journal')return <PrivacyBoundary><PersonalRecordPage type={module.id}/></PrivacyBoundary>;
 if(module.id==='finance')return <PersonalFinancePage protect/>;
 if(module.id==='database'){
  const unavailablePage={title:'数据库与数据',message:'数据管理入口已收起。'};
  return <PrivacyBoundary><LifeOSWorkspace state={{status:'unknown'}} access={{authenticated:true,writable:null,loginAllowed:true}} unavailablePage={unavailablePage}/></PrivacyBoundary>;
 }
 let content;
 if(module.id==='ai-settings')content=<div style={{padding:'var(--lo-content-padding)'}}><h1>AI 服务设置</h1><DraftEditor kind="ai"/></div>;
 else if(module.id==='growth'||module.id==='articles'||module.id==='knowledge')content=<BasicWorkspace module={module.id} homeHref={privateHrefs.overview} dataHref={privateHrefs.database} recordsHref={privateHrefs.records}/>;
 else content=<DomainPage module={module} settingsHref={privateHrefs.settings} surface="personal"/>;
 return <WorkbenchShell surface="personal">{content}</WorkbenchShell>;
}
