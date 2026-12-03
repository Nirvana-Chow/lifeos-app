import {headers} from 'next/headers';
import {notFound,redirect} from 'next/navigation';
import {categories,getRecipe} from '../../../../src/cooking/catalog';
import {CookingRecipe} from '../../../../src/cooking/detail';
import {CookingFrame} from '../../../../src/cooking/frame';
import {cookingPlansPageEnabled} from '../../../../src/cooking/plan-config';
import {readPlatformPagePrincipal,readPlatformRecipeSelectionCapability} from '../../../../src/platform/runtime';
import {validateId} from '../../../../src/platform/domain';

export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 菜谱',robots:{index:false,follow:false}};

export default async function Page({params,searchParams}:{params:Promise<{id:string}>;searchParams?:Promise<Record<string,string|string[]|undefined>>}){
 const principal=await readPlatformPagePrincipal(await headers()).catch(()=>null);
 if(!principal)redirect('/login');
 const recipe=getRecipe((await params).id);
 if(!recipe)notFound();
 const category=categories.find(entry=>entry.id===recipe.category);
 if(!category)notFound();
 const cookingPlanEnabled=cookingPlansPageEnabled(process.env);
 const query=cookingPlanEnabled?(await searchParams)?.fromSchedule:undefined;
 let scheduleOrigin:{eventId:string;ownerId:string}|undefined;
 if(typeof query==='string'){
  try{scheduleOrigin={eventId:validateId(query),ownerId:principal.userId};}catch{}
 }
 return <CookingFrame title={recipe.name}><CookingRecipe recipe={recipe} categoryLabel={category.label}
  recipeSelectionEnabled={await readPlatformRecipeSelectionCapability()}
  cookingPlanEnabled={cookingPlanEnabled} {...(scheduleOrigin?{scheduleOrigin}:{})}/></CookingFrame>;
}
