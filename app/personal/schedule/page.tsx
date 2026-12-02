import {OwnerPageReadUnavailable} from '../../../src/session-duration/guard';
import {personalLoginHref} from '../../../src/session-duration/client';
import {headers} from 'next/headers';
import {redirect} from 'next/navigation';
import {readPlatformPagePrincipal} from '../../../src/platform/runtime';
import {PrivacyBoundary} from '../../../src/personal-candidate/privacy';
import {validateId} from '../../../src/platform/domain';
import {PersonalCalendarPage} from '../../../src/calendar-candidate/personal-page';
export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 日程',robots:{index:false,follow:false}};
export default async function Page({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 let principal=null;
 try{principal=await readPlatformPagePrincipal(await headers(),{distinguishUnavailable:true});}
 catch{return <OwnerPageReadUnavailable/>;}
 const query=await searchParams;
 if(!principal)redirect(personalLoginHref('/personal/schedule',query));
 let recordId:string|undefined;
 if(query.record){
  try{recordId=validateId(query.record);}catch{}
 }
 const returnHref=query.from==='overview'?recordId?'/personal#overview-calendar-'+recordId:'/personal':undefined;
 return <PrivacyBoundary><PersonalCalendarPage recordId={recordId} returnHref={returnHref}/></PrivacyBoundary>;
}
