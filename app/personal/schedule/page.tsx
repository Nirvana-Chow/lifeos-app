import {createHash} from 'node:crypto';
import {OwnerPageReadUnavailable} from '../../../src/session-duration/owner-page-read-unavailable';
import {personalLoginHref} from '../../../src/session-duration/client';
import {headers} from 'next/headers';
import {redirect} from 'next/navigation';
import {readPlatformPagePrincipal} from '../../../src/platform/runtime';
import {PrivacyBoundary} from '../../../src/personal-candidate/privacy';
import {validateId} from '../../../src/platform/domain';
import {PersonalCalendarPage} from '../../../src/calendar-candidate/personal-page';
import {cookingPlansPageEnabled} from '../../../src/cooking/plan-config';
import {recipeSelectionKeyPattern} from '../../../src/cooking/recipe-selection-domain';
import {parseCookingRecipeSource} from '../../../src/cooking/recipe-source';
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
 const cookingPlanEnabled=cookingPlansPageEnabled(process.env);
 const recipeId=cookingPlanEnabled&&query.record===undefined&&query.from===undefined&&
  typeof query.recipe==='string'&&recipeSelectionKeyPattern.test(query.recipe)?query.recipe:undefined;
 const suppliedSource=typeof query.source==='string'?query.source:undefined;
 const parsedSource=parseCookingRecipeSource(suppliedSource);
 const sourceUrl=recipeId&&parsedSource&&createHash('sha256').update(parsedSource.hashInput).digest('hex').slice(0,16)===recipeId?
  suppliedSource:undefined;
 const currentRecipe=recipeId&&sourceUrl?(await import('../../../src/cooking/catalog')).getRecordableRecipe(recipeId):undefined;
 const recipe=recipeId?{id:recipeId,sourceUrl,title:currentRecipe?.sourceUrl===sourceUrl?currentRecipe?.name:undefined}:undefined;
 return <PrivacyBoundary><PersonalCalendarPage recordId={recordId} returnHref={returnHref}
  cookingPlanEnabled={cookingPlanEnabled} plannedRecipe={recipe}/></PrivacyBoundary>;
}
